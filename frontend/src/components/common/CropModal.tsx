import React, { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import ReactCrop, { centerCrop, makeAspectCrop, Crop, PixelCrop } from "react-image-crop";
import { FaUndo, FaRedo, FaArrowsAltH, FaArrowsAltV, FaExpand, FaSyncAlt } from '../icons/animated';
import "react-image-crop/dist/ReactCrop.css";

import Tooltip from "./Tooltip";
import { useEscapeToClose } from "./useEscapeToClose";

type CropModalProps = {
  image: string;
  title?: string;
  initialAspect?: number;
  hint?: string;
  onClose: () => void;
  onCropComplete: (data: {
    x: number;
    y: number;
    width: number;
    height: number;
    rotation: number;
    flip: { horizontal: boolean; vertical: boolean };
  }) => void | Promise<void>;
};

const ASPECT_RATIOS = [
  { id: "16:9", value: 16 / 9 },
  { id: "4:3", value: 4 / 3 },
  { id: "1:1", value: 1 },
  { id: "free", value: undefined },
];

/** converts a crop box over a center-scaled (`transform: scale(zoom)`) image into clamped natural pixel coordinates */
export function computeNaturalCropRect(
  activeCrop: { x: number; y: number; width: number; height: number },
  imgWidth: number,
  imgHeight: number,
  naturalWidth: number,
  naturalHeight: number,
  zoom: number
): { x: number; y: number; width: number; height: number } {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const safeW = imgWidth > 0 ? imgWidth : 1;
  const safeH = imgHeight > 0 ? imgHeight : 1;

  // CSS `transform: scale(zoom)` scales around the image's center (W/2, H/2) while ReactCrop measures unscaled layout px
  const unzoomedX = safeW / 2 + (activeCrop.x - safeW / 2) / safeZoom;
  const unzoomedY = safeH / 2 + (activeCrop.y - safeH / 2) / safeZoom;
  const unzoomedW = activeCrop.width / safeZoom;
  const unzoomedH = activeCrop.height / safeZoom;

  const scaleX = naturalWidth / safeW;
  const scaleY = naturalHeight / safeH;

  const x = Math.min(naturalWidth, Math.max(0, unzoomedX * scaleX));
  const y = Math.min(naturalHeight, Math.max(0, unzoomedY * scaleY));
  const width = Math.min(naturalWidth - x, Math.max(1, unzoomedW * scaleX));
  const height = Math.min(naturalHeight - y, Math.max(1, unzoomedH * scaleY));

  return { x, y, width, height };
}

export default function CropModal({
  image,
  title,
  initialAspect = 16 / 9,
  hint,
  onClose,
  onCropComplete,
}: CropModalProps) {
  const { t } = useTranslation("shell");
  const [crop, setCrop] = useState<Crop>();
  const [completedCrop, setCompletedCrop] = useState<PixelCrop>();
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [aspect, setAspect] = useState<number | undefined>(initialAspect);
  const [flip, setFlip] = useState({ horizontal: false, vertical: false });
  const [customRes, setCustomRes] = useState({ width: 0, height: 0 });
  const [loading, setLoading] = useState(false);
  // not while the crop is being saved
  useEscapeToClose(onClose, !loading);

  const imgRef = useRef<HTMLImageElement>(null);

  function onImageLoad(e: React.SyntheticEvent<HTMLImageElement>) {
    const { width, height } = e.currentTarget;
    const initialCrop = centerCrop(
      makeAspectCrop({ unit: "%", width: 90 }, aspect || 1, width, height),
      width,
      height
    );
    setCrop(initialCrop);
  }

  useEffect(() => {
    if (imgRef.current && aspect !== undefined) {
      const { width, height } = imgRef.current;
      const newCrop = centerCrop(
        makeAspectCrop({ unit: "%", width: 90 }, aspect, width, height),
        width,
        height
      );
      setCrop(newCrop);
    }
  }, [aspect]);

  useEffect(() => {
    if (completedCrop) {
      setCustomRes({
        width: Math.round(completedCrop.width),
        height: Math.round(completedCrop.height),
      });
    }
  }, [completedCrop]);

  const handleReset = () => {
    setZoom(1);
    setRotation(0);
    setAspect(initialAspect);
    setFlip({ horizontal: false, vertical: false });
    if (imgRef.current) {
      const { width, height } = imgRef.current;
      setCrop(centerCrop(makeAspectCrop({ unit: "%", width: 90 }, initialAspect || 1, width, height), width, height));
    }
  };

  const handleCustomResChange = (type: "width" | "height", val: string) => {
    const num = parseInt(val) || 0;
    const next = { ...customRes, [type]: num };
    setCustomRes(next);
    if (next.width > 0 && next.height > 0) {
      setAspect(next.width / next.height);
    }
  };

  const handleSave = async () => {
    if (!imgRef.current || loading) return;

    const activeCrop = completedCrop
      ? completedCrop
      : crop
        ? {
            unit: "px" as const,
            x: crop.unit === "%" ? (crop.x / 100) * imgRef.current.width : crop.x,
            y: crop.unit === "%" ? (crop.y / 100) * imgRef.current.height : crop.y,
            width: crop.unit === "%" ? (crop.width / 100) * imgRef.current.width : crop.width,
            height: crop.unit === "%" ? (crop.height / 100) * imgRef.current.height : crop.height,
          }
        : null;

    if (!activeCrop) return;

    setLoading(true);
    const rect = computeNaturalCropRect(
      activeCrop,
      imgRef.current.width,
      imgRef.current.height,
      imgRef.current.naturalWidth,
      imgRef.current.naturalHeight,
      zoom
    );

    try {
      await Promise.resolve(
        onCropComplete({
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          rotation,
          flip,
        })
      );
    } finally {
      setLoading(false);
    }
  };

  // portalled to <body>: inside the blurred, animated settings panel "fixed" pins to that panel
  return createPortal(
    <div className="crop-modal-overlay">
      <div className="crop-modal" role="dialog" aria-modal="true" aria-label={title ?? t("crop.title")}>
        <div className="crop-modal-header">
          <div className="header-left">
            <FaExpand className="header-icon" />
            <h3>{title ?? t("crop.title")}</h3>
          </div>
          <Tooltip content={t("crop.resetTooltip")}>
            <button className="reset-btn" onClick={handleReset} disabled={loading}>
              <FaSyncAlt /> {t("common:reset")}
            </button>
          </Tooltip>
        </div>

        <div className="crop-container-wrapper">
          <div
            className="crop-container"
            style={{
              transform: `rotate(${rotation}deg) scaleX(${flip.horizontal ? -1 : 1}) scaleY(${flip.vertical ? -1 : 1})`,
              transition: "transform 0.3s ease"
            }}
          >
            <ReactCrop
              crop={crop}
              onChange={(c) => setCrop(c)}
              onComplete={(c) => setCompletedCrop(c)}
              aspect={aspect}
              className="custom-react-crop"
            >
              <img
                ref={imgRef}
                alt={t("crop.imageAlt")}
                src={image}
                onLoad={onImageLoad}
                crossOrigin="anonymous"
                style={{
                  maxWidth: "100%",
                  maxHeight: "400px",
                  transform: `scale(${zoom})`,
                  transition: "transform 0.2s ease"
                }}
              />
            </ReactCrop>
          </div>
        </div>

        <div className="crop-toolbar">
          <div className="toolbar-section">
            <label>{t("crop.aspectRatio")}</label>
            <div className="aspect-buttons">
              {ASPECT_RATIOS.map((ratio) => (
                <button
                  key={ratio.id}
                  className={`toolbar-btn ${aspect === ratio.value ? "active" : ""}`}
                  onClick={() => setAspect(ratio.value)}
                >
                  {ratio.id === "free" ? t("crop.free") : ratio.id}
                </button>
              ))}
            </div>
            <div className="custom-res-row">
              <div className="res-input-group">
                <span>{t("crop.widthShort")}</span>
                <input
                  type="number"
                  value={customRes.width}
                  onChange={(e) => handleCustomResChange("width", e.target.value)}
                  placeholder={t("crop.width")}
                />
              </div>
              <div className="res-input-group">
                <span>{t("crop.heightShort")}</span>
                <input
                  type="number"
                  value={customRes.height}
                  onChange={(e) => handleCustomResChange("height", e.target.value)}
                  placeholder={t("crop.height")}
                />
              </div>
            </div>
          </div>

          <div className="toolbar-section">
            <label>{t("crop.rotateFlip")}</label>
            <div className="transform-buttons">
              <Tooltip content={t("crop.rotateLeft")}>
                <button className="toolbar-btn" onClick={() => setRotation((r) => r - 90)} aria-label={t("crop.rotateLeft")}>
                  <FaUndo />
                </button>
              </Tooltip>
              <Tooltip content={t("crop.rotateRight")}>
                <button className="toolbar-btn" onClick={() => setRotation((r) => r + 90)} aria-label={t("crop.rotateRight")}>
                  <FaRedo />
                </button>
              </Tooltip>
              <Tooltip content={t("crop.flipHorizontal")}>
                <button
                  className={`toolbar-btn ${flip.horizontal ? "active" : ""}`}
                  onClick={() => setFlip((f) => ({ ...f, horizontal: !f.horizontal }))}
                  aria-label={t("crop.flipHorizontal")}
                  aria-pressed={flip.horizontal}
                >
                  <FaArrowsAltH />
                </button>
              </Tooltip>
              <Tooltip content={t("crop.flipVertical")}>
                <button
                  className={`toolbar-btn ${flip.vertical ? "active" : ""}`}
                  onClick={() => setFlip((f) => ({ ...f, vertical: !f.vertical }))}
                  aria-label={t("crop.flipVertical")}
                  aria-pressed={flip.vertical}
                >
                  <FaArrowsAltV />
                </button>
              </Tooltip>
            </div>
          </div>

          <div className="toolbar-section zoom-section">
            <label>{t("crop.zoom", { percent: Math.round(zoom * 100) })}</label>
            <input
              type="range"
              value={zoom}
              min={1}
              max={3}
              step={0.1}
              onChange={(e) => setZoom(Number(e.target.value))}
            />
          </div>
        </div>

        <div className="crop-modal-footer">
          <p className="crop-hint">{hint ?? t("crop.hint")}</p>
          <div className="footer-actions">
            <button className="footer-btn cancel" onClick={onClose} disabled={loading}>{t("common:cancel")}</button>
            <button className="footer-btn primary" onClick={handleSave} disabled={loading}>
              {loading ? <div className="spinner"></div> : t("crop.saveApply")}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
