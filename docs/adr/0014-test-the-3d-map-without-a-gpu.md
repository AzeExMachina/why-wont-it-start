# 0014. Test the 3D map without a GPU, and in a browser with software WebGL

- Status: Accepted
- Date: 2026-12-17
- Related: FR-M7–FR-M12, NFR-3, NFR-4; ADR-0006, ADR-0013

## Context

The 3D map (ADR-0013) has three parts: pure geometry (the 3D layout, the 3D scene and the camera's maths), a Three.js renderer that turns the scene into objects, and what the GPU draws.

- Unit and component tests run in jsdom, which has no WebGL. `vitest-canvas-mock` gives the 2D canvas only.
- Three.js's scene graph, geometries, materials and `Raycaster` run without a GPU; only `WebGLRenderer` needs one.
- The CI runners have no GPU. Since Chromium 139, Chromium no longer falls back to software WebGL on its own: SwiftShader has to be turned on with `--enable-unsafe-swiftshader`, with `--use-gl=angle --use-angle=swiftshader-webgl`. The flag is "unsafe" because SwiftShader runs JIT-compiled code in the GPU process, a risk for untrusted pages, not for tests of our own app.
- Software rendering and fonts differ between platforms, so screenshots taken on Windows don't match those taken on Linux.

## Decision

1. **Pure parts, tested exactly.** `layoutProject3d` (`domain/`), `mapScene3d` and `mapCamera3d` (`ui/`) are pure functions with exact expected values from the spec, as `layoutProject` is tested now. Most of the 3D tests live here.
2. **The Three.js renderer, tested in jsdom with a stand-in for `WebGLRenderer`.** The renderer takes a function that creates its `WebGLRenderer`. Component tests pass one that records the scenes and cameras it's asked to render, and touches no GPU. Tests read the real `THREE.Scene`: objects, positions, colours, materials, what is created between frames, what is disposed, and what `pick` finds with a fixed camera. Label textures are canvases, which `vitest-canvas-mock` records as the 2D tests read them. Only `WebGLRenderer` is replaced; the code under test is the real one (testing strategy, "Tests are never weakened").
3. **`MapView` tests** give the map the same stand-in, or one that throws, for FR-M12.
4. **Browser tests with software WebGL.** A second Playwright project, `chromium-webgl`, runs only `e2e/map3d.spec.ts` with the SwiftShader flags above. The flags are used for these tests only, which load nothing but the app; the product never needs them. The `chromium` project keeps no WebGL, and its test of the 3D button checks FR-M12's fallback.
   - **Picking, end to end:** the test works out where a block appears on screen with the same pure camera function the app uses, and clicks there. The app gets no test hook.
   - **Screenshots:** `toHaveScreenshot` of the 3D view of `wwis-net`, with Playwright's clock paused and reduced motion, so nothing moves. The baselines are made on Linux in Playwright's container image, the platform CI compares on (`npm run e2e:update-snapshots`). Updating them is a commit of its own, reviewed like code.
5. **Performance:** a `vitest bench` of the 3D layout, the scene and the renderer's update for 50 services, and the manual check in Docker Desktop with a GPU (testing strategy, "Performance").

## Alternatives considered

- **Vitest's browser mode for the renderer's tests.** Real WebGL in component tests, but a second test runner setup, slower runs, and CI still has no GPU. The Playwright project covers real rendering.
- **`headless-gl` in Node.** A native module to build, WebGL 1 only, and hard to install on Windows.
- **Mocking `three`.** Would hide whether the renderer uses Three.js correctly: it would test the mock.
- **No screenshots.** Cheaper, but nothing would catch a view that renders blank, upside down or in the wrong colours.

## Consequences

- Most 3D behaviour is tested fast and exactly, without a GPU.
- Real rendering is tested in CI, at the cost of screenshot baselines to maintain and the Linux container to update them.
- The SwiftShader flags live in `playwright.config.ts` only. If Chromium removes the opt-in, the `chromium-webgl` project moves to a runner with a GPU, or to WebGPU's software adapter.
- `docs/testing.md` gains the new project, the baselines and the traceability rows for FR-M7–FR-M12 when this record is accepted (roadmap 6.9).
