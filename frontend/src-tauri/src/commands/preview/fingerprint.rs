use std::collections::{BTreeSet, HashMap};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Mutex};

use sha2::{Digest, Sha256};

pub(crate) fn sanitize_scene_time_window(start: f64, end: f64) -> (f64, f64, f64) {
    let safe_start = if start.is_finite() { start.max(0.0) } else { 0.0 };
    let mut safe_end = if end.is_finite() { end.max(safe_start) } else { safe_start };
    if safe_end - safe_start < 0.10 {
        safe_end = safe_start + 0.10;
    }
    let max_preview_secs = 15.0;
    if safe_end - safe_start > max_preview_secs {
        safe_end = safe_start + max_preview_secs;
    }
    let duration = safe_end - safe_start;
    (safe_start, safe_end, duration)
}

pub(crate) fn sampled_offsets(size: u64, sample_len: usize) -> Vec<u64> {
    let mut offsets = BTreeSet::new();
    offsets.insert(0);

    if size > sample_len as u64 {
        offsets.insert(size.saturating_sub(sample_len as u64));
    }

    if size > (sample_len as u64) * 2 {
        let half = size / 2;
        let middle = half.saturating_sub((sample_len as u64) / 2);
        offsets.insert(middle);
    }

    offsets.into_iter().collect()
}

fn read_up_to<R: Read>(reader: &mut R, buffer: &mut [u8]) -> std::io::Result<usize> {
    let mut total = 0;
    while total < buffer.len() {
        match reader.read(&mut buffer[total..]) {
            Ok(0) => break,
            Ok(n) => total += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(total)
}

pub(crate) fn content_fingerprint(path: &Path) -> Result<String, String> {
    const SAMPLE_BYTES: usize = 1024 * 1024;

    let metadata = std::fs::metadata(path)
        .map_err(|e| format!("Failed to read source metadata '{}': {e}", path.display()))?;
    let size = metadata.len();

    let mut file = File::open(path)
        .map_err(|e| format!("Failed to open source '{}' for fingerprinting: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    hasher.update(size.to_le_bytes());

    let mut buffer = vec![0_u8; SAMPLE_BYTES];
    for offset in sampled_offsets(size, SAMPLE_BYTES) {
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| format!("Failed to seek source '{}' for fingerprinting: {e}", path.display()))?;
        let read = read_up_to(&mut file, &mut buffer)
            .map_err(|e| format!("Failed to read source '{}' for fingerprinting: {e}", path.display()))?;
        if read > 0 {
            hasher.update(&buffer[..read]);
        }
    }

    Ok(hex::encode(hasher.finalize()))
}

pub(crate) type FingerprintCache = Arc<Mutex<HashMap<String, String>>>;

pub(crate) fn cached_fingerprint(cache: &FingerprintCache, source: &Path) -> Result<String, String> {
    let meta = std::fs::metadata(source)
        .map_err(|e| format!("Failed to read source metadata '{}': {e}", source.display()))?;
    let modified_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let key = format!("{}:{}:{}", source.to_string_lossy(), meta.len(), modified_ns);
    if let Ok(map) = cache.lock() {
        if let Some(fp) = map.get(&key) {
            return Ok(fp.clone());
        }
    }
    let fingerprint = content_fingerprint(source)?;
    if let Ok(mut map) = cache.lock() {
        if map.len() >= 256 {
            map.clear();
        }
        map.insert(key, fingerprint.clone());
    }
    Ok(fingerprint)
}

pub(crate) fn preview_cache_key_with_fingerprint(
    fingerprint: &str,
    start: f64,
    end: f64,
    fps: u32,
    is_poster: bool,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(fingerprint.as_bytes());
    hasher.update(format!("{start:.3}:{end:.3}:{fps}:{}:webp_v3", if is_poster { "poster" } else { "animated" }).as_bytes());
    let digest = hex::encode(hasher.finalize());
    digest.chars().take(24).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct ShortReader<'a> {
        data: &'a [u8],
        pos: usize,
        interrupted_once: bool,
    }

    impl Read for ShortReader<'_> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if !self.interrupted_once {
                self.interrupted_once = true;
                return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "retry"));
            }
            if self.pos >= self.data.len() {
                return Ok(0);
            }
            let take = 3.min(self.data.len() - self.pos).min(buf.len());
            buf[..take].copy_from_slice(&self.data[self.pos..self.pos + take]);
            self.pos += take;
            Ok(take)
        }
    }

    #[test]
    fn read_up_to_handles_short_reads_and_eintr() {
        let src = b"abcdefghij";
        let mut reader = ShortReader { data: src, pos: 0, interrupted_once: false };
        let mut out = vec![0u8; 16];
        let n = read_up_to(&mut reader, &mut out).unwrap();
        assert_eq!(n, src.len());
        assert_eq!(&out[..n], src);
    }
}
