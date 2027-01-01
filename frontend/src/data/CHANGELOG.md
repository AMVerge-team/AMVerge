## v2.5.1

### Russian Support, Direct DaVinci Resolve Timeline Import, New Resources Directory & Stability Fixes

- **Russian (`ru-RU`) Language**: Added full Russian translations across the app and enabled Russian in Settings, plus translated the Settings search bar and AI model loading messages across all supported languages
- **DaVinci Resolve Direct Timeline Import**: Add clips straight to your DaVinci Resolve timeline without exporting them first, with an optional compound clip toggle
- **Redesigned Resources Directory**: New two-column Resources page under Menu with category filters (`After Effects`, `Desktop Apps`, `Websites`, `Discord Bots`, `Other`), search, featured picks, dedicated detail pages per tool, and live updates
- **Feature Ideas in Menu**: Separated **Feature Ideas** from **Bug Reports** with a quick switcher under Menu > Report Bug so you can share ideas without attaching console logs or PC specs
- **GPU & Export Improvements**: Better per-codec GPU encoder detection, parallel VideoToolbox exports on macOS, proper GPU backend forwarding, and fixed accent colors on active export preset dropdown icons
- **Preview, Grid & Job Reliability**: Fixed blank clip grids when filters shrink, preview queue leaks, reveal-in-file-manager issues, minimized job aborts, re-encode queue loops, export cancel races, UTF-8 subprocess handling, and app exit shutdown stalls
- **Faster Startup & Backend Stability**: Lazy-loaded app translations for a much smaller startup bundle, removed unused assets, moved FFmpeg/FFprobe work off async worker threads, added automatic executable permission repair on macOS and Linux, and hardened child process cleanup on abort and exit
- **Scenepacks & Storage Fixes**: Prevented walkthrough data wipes, reorder crashes, folder cycles, and macOS storage overlap or stranded AI model paths
- **UI & Accessibility Polish**: Fixed over 100 accent-color CSS rules, switch contrast, focus rings, modal focus traps, export dropdown scrolling, selection bar overflow, Scene Scout error layouts, progress bars, console INFO filtering, and Events cards
- **Security & Privacy**: Confined character database paths, hardened OAuth, Events, and editor automation scripts, and added automatic redaction of sensitive paths/tokens in bug reports

## v2.5.0

### Batch Export, Character Recognition, Scene Scout Upgrades & So Much More!

- **Batch Export**: Select multiple episodes and export all their clips in one go, each episode into its own subfolder. Selection badges show counts at a glance and an exported marker tracks what you've already exported
- **Merge Clips**: Pick clips in order and merge them into a single file, losslessly. Preview the merged result before exporting, unmerge anytime, and toggle the mode straight from the toolbar
- **Trim & Split Clips**: Trim in/out points and split clips right at the playhead from the filmstrip bar under the preview. Non-destructive, with one click to restore
- **Automatic OP/ED Skip**: Reads chapters in your MKV/MP4 files and automatically skips openings, endings, and previews during scene detection and character scans
- **No Detection Import Mode**: Import whole videos or folders straight into your **Library** without cutting scenes, with the option to move them into your AMVerge folder or keep them where they are
- **Character Recognition**: Scan an episode to automatically detect and group anime characters, then build character **Scenepacks** in one click. Rename, merge, or remove characters in the review grid with optional AniList auto-naming
- **AI Voiceline Isolation & Audio/MOV Exports**: Isolate speech and voicelines from any clip and export as MP3 or WAV, plus new H.264 MOV and Audio-Only export presets
- **Scene Scout Upgrades**: Collections replace "databases" (same data, simpler name) with right-click menus everywhere. Drag and drop videos or folders into a live **Collection Queue**, search by reference image or image + text, automatically hide duplicate scenes, skip detection on pre-cut clips, keep searching while indexing runs, re-detect individual episodes with AI or keyframes, and update collections automatically when an episode changes
- **Send to After Effects**: Press Ctrl+Alt+J (or click Send to After Effects) on Windows to send your focused scene, trimmed clip, merged clip, or **Scene Scout** hit straight to After Effects from **Library**, **Scenepacks**, or **Scene Scout**, alongside filmstrip frame-step, work-area, and split-layer shortcuts
- **Redesigned Settings & GPU Support**: Clean two-column layout in **Settings** with instant search, collapsible sections, opt-in feature toggles, a GPU/device selector, plus hardware-accelerated exporting on AMD and Intel GPUs and DirectML AI upscaling on Windows
- **Customizable Keyboard Shortcuts**: Remap every shortcut with multi-key bindings and browse them in the new Keyboard Shortcuts window. Space, K, J, L, M, and F now control the preview player
- **Command Palette**: Jump anywhere with a keystroke: pages, **Tools**, **Settings**, and live **Events** in one compact search window
- **Events Page**: Dedicated **Events** sidebar with a Next Up card, quick filters, saved events, Grid/List view, split detail pane, announcement video previews, .ics calendar export, and keyboard navigation
- **Scenepacks Gallery**: Visual card grid in **Scenepacks** with cover thumbnails, hover-reactive icons, right-click menus, a two-tab Add Clips modal, direct drag-and-drop, and a thumbnail picker for character-built packs
- **Preview Player**: Previous/Next clip buttons, persistent playback speed up to 4x (smooth on Windows, macOS, and Linux), and full-resolution frame export
- **Interactive Walkthroughs**: Guided step-by-step tours with sample clips for **Scene Scout**, **Scenepacks**, and **Tools**, plus quick Help guides across the app
- **Languages, Resources & Credits**: Added Romanian, country flags in the language picker, automatic translator credits on the **Credits** page, and Tsukyio under Menu > Resources
- **Optional Crash Reporting**: Anonymous crash reports toggle in **Settings** (off by default, nothing is sent unless you opt in)
- **Fixes & Polish**: Outside-clickable modals, cleaner context menus with icons, smooth custom accent scrollbars everywhere, safer collection upgrades with automatic backups, more reliable AI installs, and an updated CLI engine

## v2.0.5

### New storage tab! Now supports Linux!

- AMVerge now supports Linux
- New Storage tab in Settings: see exactly what's taking up space and move your episodes or AI files to another drive
- Storage moves are now safe: episodes, previews, Scene Scout data, and AI models all come along, and nothing gets deleted until the move finishes
- The After Effects extension follows your storage moves, syncs episodes more reliably, and imports WebP scenes properly
- New languages: French and Simplified Chinese
- A fresh look: animated icons, smoother previews, tidier clip timestamps, and a native macOS title bar
- AI installs are more reliable, with automatic retries and a location picker on first setup
- Faster Scene Scout model loading and fewer crashes on unusual filenames, thanks to the updated CLI engine
- Lots of little fixes: Depth Map uninstall works again, preview posters start at the right frame, and nicer Discord notifications

## v2.0.2

- Added an interactive first-time Getting Started tour covering pages, detection/preview methods, Features, and a final wrap-up back in Library (replayable anytime from "How to use" in Library)
- Enabled the preview audio language selector in WebP mode so you can pick the export audio track
- Added "Show in episode" to Scene Scout's clip right-click menu to jump straight to that clip in Library
- Added Import video and Remove controls in the Tools viewer, and replaced the drop zone with clickable "isn't installed yet" install prompts when Upscaling or Depth Map packs aren't installed
- Made disabled Scenepacks and Scene Scout sidebar buttons clickable so clicking them prompts to enable or install the feature instead of being locked
- Replaced "Run in background" on feature installs with Minimize to the draggable floating card with a cancel button, and kept active installs running visibly if you click another dependency (with an option to keep or cancel the active install)
- Added an "Install all AI features" button in Settings › Features right below "Hide disabled features" (greyed out once all packs are installed)
- Kept AI Scene Detection visible and greyed out in Scene Detection Method even when disabled/hidden, opening the download prompt on click
- Fixed "Show end time" in Appearance so it works across Library and Scenepacks clips as well as Scene Scout, and enabled it by default
- Added "Show clip duration" in Appearance to display clip duration in the bottom-left corner on Library and Scene Scout
- Updated Credits to pull contributors dynamically from GitHub's `main` branch instead of a hardcoded list
- Fixed broken thumbnails on Requested / In-Review event cards and missing "Your event has been approved!" notifications on refresh/focus
- Updated bundled CLI runtime to `v1.3.3` (fixes Windows UTF-8 FFmpeg pipe crashes on WebP exports and a Scene Scout concurrent `AutoModel` import race on daemon startup)

## v2.0.1

- Fixed Windows V1 -> V2 upgrades deleting Start Menu and Desktop shortcuts so AMVerge stays visible in Start Menu Search
- Automatically restores missing Start Menu shortcuts when updating from v2.0.0

## v2.0.0

- Complete ground-up rebuild on the standalone `amverge` CLI engine for faster performance and lower memory usage
- Added AI Scene Detection (TransNetV2 with GPU acceleration) and a non-blocking background AI installer with live speed/ETA stats
- Added Scene Scout natural-language search across indexed episodes with opening/ending skip, library integration, and fast batched DB checks
- Added Scenepacks to collect and manage favorite clips across episodes
- Added Depth Maps export and post-export AI upscaling passes
- Added Exact-Copy & GPU smart merge exports with windowed keyframe checks, zero neighbor-scene bleed, live segment progress, and black-bar aspect fitting
- Raised hover previews to 15s animated WebP clips with JPG posters, bounded caches, and fixed V1 RAM buildup
- Redesigned UI chrome with animated icons, floating tooltips, AI/GPU navbar status badge, Discord Events/RPC, and Extension theme/cache sync
- Added universal macOS DMG support and automatic V1 -> V2 episode & settings migration

## v2.0.0-beta.2

- Added interactive Show in Folder button on episode items with rounded border styling
- Added Show in File Explorer option to the episode right-click context menu
- Added dedicated Show in Folder button to the Episode Panel top toolbar
- Fixed Windows File Explorer reveal commands for paths with extended UNC prefixes
- Added non-blocking background AI downloads with a minimized task bar widget
- Added real-time transfer speed, downloaded bytes, elapsed timer, and ETA statistics to the AI installer
- Configured concurrent download throughput optimization for uv package installation
- Added AI Detection and GPU status pill badge in the top navigation bar
- Added live clip selection counter and active episode breadcrumb in navbar
- Added modern pill-style window control buttons (minimize, maximize, close)
- Replaced native browser tooltips across the app with collision-aware custom floating tooltips
- Redesigned Menu tabs (About, Credits, Console, Update Logs, Bug Report) with vector icons and unified layout
- Redesigned Bug Report form with 2-column card layout and streamlined dropdown selection
- Added log severity filters and search bar to the Console tab
- Added collapsible release accordion cards to Update Logs
- Added contributor avatars and profile links in Credits

## v2.0.0-beta.1

- Complete recode of the app backend into a standalone CLI for better performance and memory management
- Added AI Scene detection (TransNetV2, ~90% accuracy)
- Added Depth maps export
- Added Dead frames removal + RIFE frame interpolation passes
- Added Scenepack feature to collect favorite clips into custom packs
- Added WebP animated previews in the grid for huge performance gains on all PCs
- Fixed memory build-up bug from V1 where clips accumulated in RAM
- Smoother and more optimized UI rendering
- Added Esc keybind navigation for menu and overlays

## v1.2.1
- Fixed hovered videos sometimes not displaying full clip content

## v1.2.0
- Added audio stream change for previewing
- Added an "Update Available!" notification in case the download button doesn't work on update notification
- Potentially fixed major issue with the app having a soft limit on its storage (if this is still an issue, please let me know)
- Fixed timeline click not working
- Fixed audio toggle resetting video
- Fixed intel macs not importing episodes properly

## v1.0.0
- Now supports mac

- Backend now merges clips that have similar thumbnails together. This should help with videos that cut weirdly

- Added export settings
  - You can now select profiles to adjust various export settings
  - Profiles have customizable icons (more customizability!)

- Added quick download buttons to clips
  - Download individual clips directly from the grid
  - Useful when you only need a few clips instead of exporting everything
  - This can be toggled in Appearance settings

- Added audio hover
  - Hovering over clips now plays audio
  - Makes it easier to find specific voice lines or sound effects

- Added Discord Rich Presence support
  - AMVerge now shows on your Discord status while you're using it

- General settings improvements
  - Added a new "General" section in Settings
  - You can now change where episodes are stored
  - Added option to reset all settings back to default

- Appearance settings updates
  - Background image improvements:
    - Now supports GIFs and more file formats
    - Includes a built-in cropper/editor for better control
    - Adjustable opacity and blur
  - Color system updates:
    - Accent color slider now automatically adjusts background color
    - Updated color slider UI to match the rest of the app
  - Can now toggle "Widescreen clip tiles" to have clips grid in 1920x1080 aspect ratio
  - Can now toggle "Show clip timestamps" to have the clip timestamps on the grid

- UI updates
  - Redesigned export interface
  - Sidebar buttons are now icon-based instead of text

- QOL
  - Added video length the video in the preview panel (next to the time bar)
  - Automatically opens location where video was exported after export (toggleable in export settings)
  - Export Now button is now disabled/faded when no clips are selected.
  - Now loads the last selected episode on startup
- Patches
  - Fixed issue where large video files wouldn't import
  - Fixed issue where 4K+ images could turn white on import