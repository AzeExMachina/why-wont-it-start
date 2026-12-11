# 0007. DOM timeline, canvas map

- Status: Accepted
- Date: 2026-12-11
- Related: FR-T1–FR-T9, FR-M1–FR-M6, NFR-3, NFR-4; ADR-0005

## Context

The extension has two visual views with different needs:

- **The timeline**: up to about 50 rows of spans and markers that change only when events arrive. It must be keyboard-accessible, readable by screen readers and easy to assert in tests.
- **The map**: nodes and arrows that animate continuously (pulsing with CPU, interpolating between stats samples every 2 s) at display rate, with up to about 50 nodes.

## Decision

- Render the **timeline with DOM elements** (positioned elements or SVG), with a shared time scale, plus an equivalent table view (FR-T8).
- Render the **map on a `<canvas>`**, drawn from a pure layout function (`layoutProject`), with a visually hidden list of buttons mirroring the nodes for keyboard and screen-reader access. Keep the drawing code behind a small renderer interface.

## Alternatives considered

- **Everything on canvas.** Smooth, but the timeline would need its own accessibility layer and tests would have to inspect drawing calls instead of the DOM.
- **Everything in DOM/SVG.** Fine for the timeline; for a continuously animating map, updating many DOM nodes every frame costs more than redrawing a canvas.
- **Three.js for the map now.** A good fit for a later 3D view, but more than a 2D map needs for 0.1. The renderer interface keeps that door open.
- **A charting or timeline library.** Saves layout work but brings its own styling (conflicting with the Docker theme, ADR-0008) and accessibility model, and makes the phase semantics harder to control.

## Consequences

- Timeline tests use Testing Library queries on real elements and an axe check; map tests cover the pure layout fully and the canvas through a mock.
- Two rendering approaches to maintain, each suited to its view.
- A Three.js renderer can replace the canvas renderer later without touching the layout or the data flow.
