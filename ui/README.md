# ProxyBridge Unified Frontend (`ui/`)

Zero-build, zero-dependency modern desktop UI shared across **macOS**, **Windows**, and **Linux**.

## Architecture

- **Pure ES Modules + CSS Design Tokens**: Zero `node_modules`, zero external CDN calls, < 100 KB total, 100% offline-ready inside native WebViews (`WKWebView`, `WebView2`, `WebKitGTK`).
- **Design Language**: macOS native single-window split skeleton × Claude / Airhand warm minimalist cards (Light & Dark adaptive).
- **Pure Visual Interaction**: Direct visual workflows with zero keyboard-shortcut clutter.
- **4-Layer Direct Traffic Anti-Noise**:
  1. Default `Proxied & Blocked` segmented view with live counters (`All` / `Direct Only` one click away)
  2. `Hide System Noise` view-level toggle (default ON, never alters routing or underlying logs)
  3. `Group by App` collapsible app cards & timeline repeat collapsing (`×N`)
  4. Hover auto-freeze & explicit Pause control + one-click right-click rule creation
- **Instant EN / ZH i18n**: Runtime switching (`Follow System` / `简体中文` / `English`).

## Local Browser Preview (No Node.js Required)

```bash
cd ui
python3 -m http.server 4173
# Open http://localhost:4173
```

## Platform Shell Integration

`src/bridge/protocol.js` automatically detects the host environment:

1. **macOS (`WKWebView`)**: Registers `window.webkit.messageHandlers.proxybridge` and calls `window.__PROXYBRIDGE_ON_MESSAGE__`.
2. **Windows & Linux (`Tauri v2`)**: Points `frontendDist` directly at `../ui` and exposes `pb_*` Rust commands talking to existing `pb_ipc` Named Pipes / Unix Sockets.
3. **Browser Preview**: Automatically activates `src/bridge/mockBridge.js`.
