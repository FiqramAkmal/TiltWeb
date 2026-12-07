# Vendored frontend libraries

This dashboard has **no build step and no npm runtime dependency**. The browser
loads these files directly through the import map in `frontend/index.html`.

| Path | Package | Version | License | Notes |
| --- | --- | --- | --- | --- |
| `three/three.module.js`, `three/three.core.js` | [three](https://www.npmjs.com/package/three) | 0.180.0 (`REVISION = '180'`) | MIT | ES module build; `three.core.js` is the internal split that `three.module.js` imports. |
| `three/addons/controls/OrbitControls.js` | three — `examples/jsm/controls/OrbitControls.js` | 0.180.0 | MIT | Orbit/zoom controls for the attitude view. Imports `three`. |
| `motion/framer-motion.js` | [framer-motion](https://www.npmjs.com/package/framer-motion) | 12.43.0 | MIT | UMD **DOM** build (`dist/framer-motion.js`, not the React build). Exposes `window.Motion` with `animate`, `stagger`, `inView`. |
| `socket.io.min.js` | [socket.io-client](https://www.npmjs.com/package/socket.io-client) | 4.8.4 | MIT | Browser bundle, exposes `window.io`. Must stay API-compatible with the Flask-SocketIO server. |

## Provenance

Copied once from the published npm tarballs (`npm pack`) and committed verbatim;
no source was edited. To refresh a library:

```bash
cd /tmp && npm pack three@0.180.0 framer-motion@12.43.0 socket.io-client@4.8.4
# extract, then copy the files listed above into frontend/vendor/
```

`three/addons/` is mapped by the import map, so `import { OrbitControls } from
'three/addons/controls/OrbitControls.js'` resolves without a bundler.
