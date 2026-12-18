# 0013. Show the map in 3D, with a floor for each network, drawn with Three.js

- Status: Accepted
- Date: 2026-12-17
- Related: FR-M1–FR-M12, NFR-2, NFR-3, NFR-4; ADR-0005, ADR-0007, ADR-0008, ADR-0014

## Context

The 2D map (FR-M1) puts each service in the group of its first network and lists its other networks as a badge. A project's network structure, which decides which services can reach which by name, is mostly hidden: two services on different networks look the same as two on one.

[ADR-0007](0007-dom-timeline-canvas-map.md) kept the map's drawing behind a renderer interface so that a Three.js renderer could take the canvas renderer's place. Version 0.2.0 adds a 3D view. What it has to work with:

- **Accessibility (NFR-4).** The 2D map lays a transparent button over each node. In a view the user can rotate, buttons can't stay over their blocks, and a block can be hidden behind another one.
- **Tests run in jsdom (ADR-0006),** which has no WebGL.
- **Size.** Three.js is much larger than the rest of the app, and most visits never open the 3D view.
- **Machines without WebGL.** Some machines run Docker Desktop without GPU acceleration, such as virtual machines and remote desktops.
- **React 18 and MUI v6 are pinned (ADR-0008).**
- The current interface only draws: `MapView` creates the renderer inside its animation-frame effect, and nothing is ever released. A `<canvas>` also keeps the first kind of context it's given, so a canvas that has drawn in 2D can't give a WebGL context.

## Decision

1. **A switch, 2D by default.** The Map tab gets a `2D` / `3D` switch (FR-M7). 2D stays the default, and the view the app falls back to (FR-M12).
2. **A floor for each network.** The 3D view has its own pure layout, `layoutProject3d` in `domain/` (spec §7, "3D map layout"): one floor per network, stacked by name; each service a block on its first network's floor, the floor of its 2D group; a pillar up to its other networks' floors, with a pad on each. Every floor shares one grid of cells, so pillars stand straight. Each arrow runs on the lowest floor its two services share, or straight between floors, marked, when they share none (FR-M9). The 2D layout doesn't change.
3. **One scene, two views.** What changes from frame to frame (a block's height by phase, colours, labels, the pulse, the arrows' curves) comes from a pure `mapScene3d` in `ui/`, which takes the node lines and pulse from `mapScene`, so both views say the same thing.
4. **Plain Three.js behind the renderer interface.** The interface grows a lifecycle: a renderer is created for one canvas, draws a frame, resizes, tells which service is at a point, and is disposed. `MapView` gives each view its own canvas. The Three.js renderer creates its objects once and updates them in place, and redraws a label's texture only when its text changes (NFR-3).
5. **Loaded when first needed.** `MapView` loads the Three.js renderer with `import()` the first time 3D is chosen, so Vite puts Three.js in a file of its own. That file is part of the extension's image, so loading it is no network call (NFR-2).
6. **Accessibility.** A visible list of the services beside the view, with the same accessible names as the 2D buttons (FR-M11); the pointer picks blocks with a `Raycaster`; every camera move has a button, so no move needs a drag (FR-M10, WCAG 2.2 2.5.7). The view doesn't pan, so there is no move without a button.
7. **WebGL 2 only.** When the context can't be created or is lost, the map falls back to 2D and says why (FR-M12).

## Alternatives considered

- **3D as the default, or 3D in place of 2D.** The 2D map is the view that is fully tested and accessible, and machines without WebGL need it anyway.
- **The 2D layout lifted into 3D, with height for memory or for phase.** Cheaper, with no new code in `domain/`, but the third dimension would only repeat what each node already says. Floors show something the 2D map can't.
- **A block on every floor a service is on.** Shows membership without pillars, but repeats every service on several networks, and the map would no longer have one node per service to select (FR-M1, FR-M5).
- **A compact grid for each floor.** Tidier floors, but a service on several networks would stand at a different place on each, and its pillar would slant or break.
- **React Three Fiber.** A declarative scene, popular, but it replaces the renderer interface with components and puts React's reconciler in the frame loop. React 18 means its v8 line, and moving to React 19 would mean moving to v9 as well. Its tests need its own test renderer.
- **Three.js's WebGPU renderer.** Not needed for a scene this small, and WebGL 2 is the API that Docker Desktop's embedded Chromium is most likely to offer. Revisit if WebGL is deprecated there.
- **A visually hidden list, with the focus shown in the scene.** The focused block can be behind another one or out of view, so the focus wouldn't always be visible (WCAG 2.4.7).
- **Buttons that follow their blocks** (each node projected at every frame). Keeps the 2D model, but moves up to 50 elements at every frame, and the button on top isn't always the block in front.

## Consequences

- The 3D view shows the network structure, and a dependency between services that share no network stands out. That makes a later finding for it easy to add (a separate spec change, spec §11 "Later").
- A second layout and a second scene to maintain, each tested on its own like the 2D ones (ADR-0014).
- GPU resources must be disposed of explicitly: geometries, materials, textures and the renderer.
- Three.js changes between releases (its migration guide lists what breaks). The version is pinned, and upgraded in its own pull request.
- The renderer interface now has a lifecycle, which the 2D renderer implements too, with an empty `dispose`.
- Revisit if the labels don't stay readable at 50 services, or if Docker Desktop's renderer drops WebGL 2.
