# 🐈‍⬛ ConverCat

**ConverCat** is a lightweight, privacy-first, 100% client-side file conversion web application built with vanilla ES Modules, HTML5 Canvas, pure-JS binary encoders, and WebAssembly FFmpeg.

Every image, video, audio, and PDF conversion happens locally inside your browser — **no files are ever uploaded to external servers**.

---

## Main Features

- **Images**: Batch conversion with transparency preservation/flattening, EXIF orientation support, quality and max-width controls, safe SVG sanitization, magic-byte validation, and explicit warnings when animated GIF/WEBP files are dropped into static image mode.
- **Video & Audio**: Lazy-loaded local FFmpeg.wasm engine with real download & encoding progress, optional lossless stream-copy remuxing (with automatic re-encode fallback), animated GIF/WEBP creation, audio extraction, per-item & batch cancellation, and strict virtual filesystem cleanup.
- **Images → PDF**: Multi-image PDF 1.4 generator with zero external dependencies, drag-and-drop and button page reordering, A4 / A3 / Letter / Custom (mm) / Fit-to-Image page sizes, portrait/landscape/auto orientation, adjustable margins, image fitting modes (*Fit inside*, *Fill/crop*, *Preserve original proportions*), quality presets, and live visual page previews before generation.
- **Batch Productivity**: Drag-and-drop, file picker, clipboard paste (`Ctrl+V`), individual downloads, and pure-JS `.zip` batch downloads with sanitized filenames.
- **Progressive Web App (PWA)**: Installable web app with offline app shell caching and lazy on-demand caching of the FFmpeg bundle, engineered with relative paths for GitHub Pages project subpaths.
- **Accessible & Responsive**: Semantic HTML, ARIA roles and live status announcements, keyboard navigation, visible focus states, `prefers-reduced-motion` support, and responsive layouts across desktop, tablet, and mobile screens.

---

## Supported Formats

### Images
| Direction | Formats |
| --- | --- |
| **Input** | PNG, JPG / JPEG, WEBP, AVIF, GIF, BMP, SVG, ICO (plus HEIC/HEIF/TIFF when natively decodable by the browser) |
| **Output** | PNG, JPG / JPEG, WEBP, AVIF *(when supported by the browser)*, BMP (24-bit), ICO (PNG-in-ICO up to 256×256) |

> **Note on animated images**: Static image conversion exports only the first frame of animated GIF or animated WEBP files. ConverCat detects animation via binary header inspection, warns you directly on the file card, and provides a one-click button to send the file to the **Videos & Audio** tab.

### Video & Audio (FFmpeg.wasm)
| Direction | Formats |
| --- | --- |
| **Input** | MP4, MKV, WEBM, MOV, AVI, FLV, WMV, M4V, MPG/MPEG, 3GP, TS, OGV, GIF, Animated WEBP, MP3, WAV, M4A, OGG, FLAC, AAC, OPUS |
| **Output** | MP4 (`libx264` + `aac`), MKV (`libx264` + `aac`), WEBM (`libvpx` VP8 + `libopus`), MOV (`libx264` + `aac`), AVI (`mpeg4` + `libmp3lame`), GIF (256-color palette), Animated WEBP (`libwebp`), MP3 (`libmp3lame`), WAV (`pcm_s16le`) |

### Images → PDF
- **Input**: PNG, JPG / JPEG, WEBP, AVIF, GIF, BMP, SVG
- **Output**: Multi-page PDF 1.4 (`application/pdf`)

---

## Privacy Architecture

- **Zero uploads**: All decoding, transcoding, PDF assembly, and ZIP packaging execute locally in browser memory and Web Workers.
- **Zero external requests**: No CDNs, external font hosts, analytics scripts, or telemetry beacons.
- **Defensive input handling**:
  - Files are validated by **magic bytes**, not file extensions alone.
  - SVG files are sanitized (removing `<script>`, `<foreignObject>`, `on*` handlers, and external URLs) before rendering.
  - Generated download filenames and ZIP archive entries are sanitized to strip path traversal characters, control bytes, and reserved OS filenames.
  - Temporary `ImageBitmap` objects, canvases, virtual FFmpeg files, and `ObjectURL` references are explicitly cleaned up after use.

---

## Technologies

- **Core**: Vanilla JavaScript (ES Modules), HTML5 Canvas / `createImageBitmap`, Web Workers, Service Worker API.
- **Video/Audio Engine**: Bundled `@ffmpeg/ffmpeg` wrapper (`vendor/ffmpeg/ffmpeg.js`) + self-contained single-threaded FFmpeg.wasm inline bundle (`vendor/ffmpeg-inline.js`, ~43 MB, lazy-loaded on demand).
- **Pure-JS Encoders**: Built-in 24-bit BMP encoder, PNG-in-ICO packager, CRC32 ZIP (STORE) packager, and PDF 1.4 DCTDecode generator — zero runtime npm dependencies.

---

## Project Structure

```text
ConverCat/
├── index.html
├── manifest.json
├── sw.js
├── README.md
├── LICENSE
├── .gitignore
├── icons/
│   ├── icon.svg
│   ├── icon-192.png
│   └── icon-512.png
├── css/
│   ├── base.css
│   ├── layout.css
│   ├── components.css
│   ├── animations.css
│   └── responsive.css
├── js/
│   ├── app.js
│   ├── core/
│   │   ├── config.js
│   │   ├── errors.js
│   │   ├── events.js
│   │   ├── queue.js
│   │   ├── state.js
│   │   └── utils.js
│   ├── converters/
│   │   ├── audio-converter.js
│   │   ├── image-converter.js
│   │   ├── pdf-converter.js
│   │   └── video-converter.js
│   ├── services/
│   │   ├── download-service.js
│   │   ├── ffmpeg-service.js
│   │   ├── file-service.js
│   │   └── storage-service.js
│   └── ui/
│       ├── components.js
│       ├── mascot.js
│       ├── notifications.js
│       ├── tabs.js
│       └── theme.js
├── tests/
│   └── unit.test.mjs
└── vendor/
    ├── ffmpeg/
    │   └── ffmpeg.js
    └── ffmpeg-inline.js
```

---

## Installation & Local Execution

ConverCat requires no build step or package installation. Because it uses native **ES Modules** and a **Service Worker**, serve the repository over a local HTTP server (opening `index.html` directly via `file://` is blocked by browser CORS policies for ES Modules).

Using Python 3:
```bash
python -m http.server 8080
```

Or using Node.js:
```bash
npx serve . -l 8080
```

Then open `http://localhost:8080/` in your browser.

### Running Automated Unit Tests

With Node.js 20+:
```bash
node --test tests/unit.test.mjs
```

---

## GitHub Pages Deployment

ConverCat uses **relative paths** across `index.html`, `manifest.json`, `sw.js`, CSS, and JS modules so it deploys cleanly to both user sites (`https://<user>.github.io/`) and project subpaths (`https://<user>.github.io/ConverCat/`).

1. Push the full repository — including `vendor/` — using Git:
   ```bash
   git init
   git add .
   git commit -m "Deploy ConverCat"
   git branch -M main
   git remote add origin https://github.com/<your-user>/ConverCat.git
   git push -u origin main
   ```
   > **Important**: `vendor/ffmpeg-inline.js` is ~43 MB. GitHub's web upload UI enforces a 25 MB file limit, so you **must commit and push via Git** (it is well under GitHub's 100 MB per-file Git limit).
2. In your GitHub repository, go to **Settings → Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**, choose `main` and `/ (root)`, and click **Save**.
4. Wait ~1 minute and open `https://<your-user>.github.io/ConverCat/`.

---

## Browser Compatibility

| Feature | Chrome / Edge | Firefox | Safari |
| --- | --- | --- | --- |
| PNG / JPG / WEBP / BMP / ICO | Yes | Yes | Yes |
| AVIF output encoding | Yes (modern builds) | Partial (version-dependent; disabled automatically if unsupported) | Partial (disabled automatically if unsupported) |
| HEIC / HEIF input decoding | No (browser limitation) | No | Yes (macOS / iOS) |
| FFmpeg.wasm Video & Audio | Yes | Yes | Yes (memory-limited on mobile Safari for large videos) |
| Images → PDF & ZIP | Yes | Yes | Yes |
| Offline PWA (Service Worker) | Yes | Yes | Yes |

ConverCat automatically probes output image format support at startup and disables unsupported formats (such as AVIF on browsers without canvas AVIF encoding) instead of failing silently.

---

## Known Limitations

- **Browser memory limits**: FFmpeg.wasm operates inside browser RAM. Very large videos (> 250 MB on mobile or > 1.5 GB on desktop) may trigger browser out-of-memory errors. ConverCat defaults to **1 concurrent media conversion** and displays warnings for large files.
- **Single-threaded FFmpeg.wasm**: To remain compatible with static hosting like GitHub Pages (which does not set `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` headers required for `SharedArrayBuffer`), ConverCat uses the single-threaded FFmpeg core. Long HD/4K videos take longer than native desktop FFmpeg.
- **WebM codec**: Uses VP8 (`libvpx`) + Opus (`libopus`), as VP9 is not compiled into the bundled WASM binary.
- **Offline video conversion**: Because `vendor/ffmpeg-inline.js` (~43 MB) is intentionally not precached on initial page load, run at least one video/audio conversion while online so the Service Worker caches the FFmpeg bundle for subsequent offline sessions.

---

## Troubleshooting

- **Blank page when double-clicking `index.html` (`file://`)**: Start a local HTTP server (`python -m http.server 8080` or `npx serve .`). Modern browsers block `<script type="module">` over `file://`.
- **FFmpeg fails to load**: Verify that `vendor/ffmpeg/ffmpeg.js` and `vendor/ffmpeg-inline.js` are present and pushed via Git (not skipped by `.gitignore` or truncated by web upload).
- **Out-of-memory error during video conversion**: Keep *Conversões simultâneas* set to `1`, lower output resolution (e.g., `720p`), or close heavy browser tabs.
- **Service Worker serving old files during local development**: Open DevTools → Application → Service Workers → click **Unregister** and hard-reload (`Ctrl+Shift+R`).
