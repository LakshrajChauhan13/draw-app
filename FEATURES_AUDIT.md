# Excalidraw Feature Audit

Audit scope: the current working tree in `apps/draw-fe`, `apps/ws-server`, `apps/http-server`, `packages/db`, and `packages/common`. The existing uncommitted source changes were included. Generated `.next`, `dist`, and TypeScript build artifacts were not treated as implementation evidence. `packages/backend-common` is referenced by the servers but is outside the requested package scope.

Status meanings: **Done** means the named capability is implemented and usable at a basic level; **Half-baked** means a partial version exists but important expected behavior is absent or broken; **Missing** means no implementation was found in the audited source.

## 1. Shape storage, rendering, hit-testing, and sync

### Storage and loading

- `apps/draw-fe/draw/index.ts` defines the `Shapes` union: `rect` stores `startX`, `startY`, `width`, `height`; `circle`, `line`, and `triangle` store start/end coordinates. There are no style, rotation, grouping, deletion, ordering, or version fields.
- On the client, the page flow is `CanvasPage` in `apps/draw-fe/app/canvas/[roomId]/page.tsx` → `getExistingShapes` in `apps/draw-fe/api/room.api.ts` → `RoomCanvas` → `Canvas`. `getExistingShapes` parses each `Chat.message` JSON string. The returned array is passed as `gotExistingShapes` and then aliased as `existingShapes` inside `draw()`.
- In Postgres, `packages/db/prisma/schema.prisma` stores each element in `Chat`: `message` contains serialized JSON and nullable `shapeId` indexes the logical shape. The row's integer `id` is separate. `shapeId` is globally `@unique`, not unique per room; `Chat` has no ordering/version/deletion metadata. `packages/db/src/index.ts` only configures and exports the Prisma client.
- The model and state are mutable: `draw()` pushes new elements and changes their coordinates directly; `Canvas`'s WebSocket handler also pushes/replaces entries in that same array. There is no normalized document/store or immutable operation history.

### Rendering

- `renderCanvas()` in `apps/draw-fe/draw/index.ts` clears the bitmap, fills it black, and traverses the shape array in order. It uses a hard-coded white 1px stroke. Rectangles use `strokeRect`; circles use `ellipse`; lines use `moveTo`/`lineTo`; triangles use `drawTrianglePath()`.
- Selection is drawn by `renderCanvas()` from an optional `selectedShapeId`: it draws an expanded blue bounding rectangle and four corner handles. Previews are drawn with a dashed blue stroke. Shapes are therefore rendered in array order, with later array elements over earlier ones.
- `Canvas` sizes the element with `window.innerWidth/innerHeight` in JSX; there is no resize observer or device-pixel-ratio backing-store adjustment. No scene/camera transform exists.

### Hit-testing and pointer behavior

- `getShapeBounds()` in `apps/draw-fe/utils/hitDetection.ts` normalizes axis-aligned bounds, including negative rectangle dimensions and backwards endpoints.
- `getResizeHandleAtPosition()` checks four corner handles; `getShapeAtPosition()` traverses the array in reverse, making the last drawn element the first hit candidate. Rectangles use filled AABB containment; ellipses use the normalized ellipse equation; lines and triangles use their entire AABB, which creates false-positive hits.
- `draw()` in `apps/draw-fe/draw/index.ts` converts client pointer coordinates to canvas coordinates in `getLocalCoordinates()`, then handles `mousedown`, `mousemove`, and `mouseup`. Selection mode supports one selected element, dragging, and four-corner resizing. Other tools draw a preview from pointer-down to pointer-up and append the result.
- These are mouse-only listeners attached to the canvas. There is no pointer capture/touch path, marquee, multi-selection, edge handles, rotation, keyboard deletion, or hover-aware cursor. Pointer-up outside the canvas can leave the active gesture unfinished.

### Synchronization and persistence

- `WebSocketContextProvider` in `apps/draw-fe/ContextAPI/WebSocketContextProvider.tsx` connects via `react-use-websocket` to `NEXT_PUBLIC_WS_BACKEND_URL` (fallback `ws://localhost:8080`). It reads a JavaScript-readable `wsToken` cookie and puts it in the WebSocket URL.
- `Canvas` sends `join`; `apps/ws-server/src/index.ts` verifies the room, keeps room sockets in process-local `rooms`, and sends join/leave `system` messages. `handleJoin()` caps the in-memory room at ten sockets.
- While drawing, `draw()` sends `draw-preview`; the server relays `live-preview-update`. On completion it sends `draw`; the server broadcasts `received` and creates a `Chat` row. During move/resize, `shape-moving` relays transient geometry without database persistence; `update-shape` broadcasts and updates the row. The local canvas mutates immediately.
- `Canvas` keeps just one `collaboratorPreviewRef`, with no sender identity. Concurrent previews overwrite one another, and any clear-preview clears the single slot. The server broadcasts to everyone else in the current room but does not identify the sender in preview messages.
- `PUBLIC_VIEW` is guarded in the React UI (`isReadOnly`) and private room reads are filtered in the HTTP route. However, the WebSocket protocol does not enforce room access mode or admin identity for drawing, shape updates, previews, or access-mode changes. `access-mode-update` is only a broadcast; the server does not persist/authorize it. See blockers below.

## 2. Feature matrix

| Area | Feature | Status | Current evidence / limitation |
|---|---|---|---|
| Tools | Selection tool | Half-baked | `Canvas.tsx` tool list; `draw()` has single selection/move/resize; only one selected ID in the renderer. |
| Tools | Rectangle | Done | `draw()` creates rectangles; `renderCanvas()` renders them; `Canvas.tsx` exposes the tool. Basic outline only. |
| Tools | Ellipse | Done | `draw()` creates circle/ellipse endpoint geometry; `renderCanvas()` uses `ctx.ellipse`; tool exposed. |
| Tools | Line | Half-baked | `draw()` and renderer provide a two-point line; hit-testing is its full AABB and resize normalizes endpoints, potentially changing diagonal orientation. |
| Tools | Triangle | Half-baked | `drawTrianglePath()` renders a fixed isosceles triangle; hit-testing uses AABB; not the standard Excalidraw shape/tool set. |
| Tools | Diamond | Missing | No type, tool, renderer, or hit-test found. |
| Tools | Arrow (straight/elbow/curved, arrowheads) | Missing | No arrow geometry or controls. |
| Tools | Free draw / pencil | Missing | No point-list shape or freehand input. |
| Tools | Text | Missing | No text shape or inline editor. |
| Tools | Image | Missing | No image element or asset pipeline. |
| Tools | Frame / section | Missing | No frame model or tool. |
| Tools | Eraser | Missing | No eraser or delete interaction. |
| Tools | Laser pointer | Missing | No temporary pointer/ink tool. |
| Tools | Hand tool / tool lock | Missing | No hand/pan tool or lock state. |
| Selection | Click select topmost | Half-baked | `getShapeAtPosition()` scans reverse order; line/triangle AABB gives inaccurate selection and ellipse selection tests interior rather than stroke. |
| Selection | Drag to move | Half-baked | `draw()` mutates a selected shape live and sends `shape-moving`; only single selection, and no pointer capture. |
| Selection | Resize | Half-baked | Four corner handles only via `getResizeHandleAtPosition()`/`resizeShape()`; no edge handles, modifier constraints, or handle flipping; line direction can change. |
| Selection | Marquee / box selection | Missing | No drag-selection state or rectangle query. |
| Selection | Multi-select, Shift-click, select all | Missing | State and hit flow support one shape only; no key handler. |
| Selection | Rotation | Missing | No angle in model or rotation affordance. |
| Selection | Delete / backspace selected | Missing | No delete action or protocol event. |
| Selection | Hover cursor feedback | Missing | `Canvas.tsx` only chooses default/crosshair based on mode; no hit/handle cursor. |
| Style panel | Stroke/fill color and fill type | Missing | `renderCanvas()` hardcodes white stroke; no fill or selected-style UI. |
| Style panel | Stroke width/style, roughness, opacity, roundness | Missing | Renderer hardcodes 1px solid stroke; `Shapes` has no style properties. |
| Style panel | Text formatting / arrowheads | Missing | No text or arrow element. |
| Style panel | Canvas background/theme control | Missing | Canvas paint is hard-coded black. CSS app theme is unrelated to the drawing surface. |
| Pan / zoom | Pan gestures / hand tool | Missing | No camera state or pan handlers in `draw()`/`Canvas`. |
| Pan / zoom | Zoom, fit, reset | Missing | No zoom state, transform, or controls. |
| Pan / zoom | Resize and HiDPI handling | Missing | `Canvas.tsx` sets intrinsic width/height from window once; no resize or DPR logic. |
| History | Undo / redo | Missing | No history stack, commands, or keyboard bindings; transient and committed state are not separated. |
| Clipboard | Copy / cut / paste / duplicate | Missing | No clipboard model or keyboard handlers. |
| Clipboard | Paste image/text from system clipboard | Missing | No clipboard events or corresponding shape types. |
| Grouping | Group / ungroup / edit group | Missing | No group IDs or group operations. |
| Z-order | Bring forward/front, send backward/back | Half-baked | Array order implicitly determines draw/hit order; no actions, persistent order field, or synchronized reorder operation. |
| Snapping | Grid, alignment guides, angle constraints | Missing | No guide or snap calculation in pointer flow. |
| Export / import | PNG/SVG/JSON export, copy as PNG | Missing | No export actions or serializers. JSON is used only as internal per-shape transport/storage. |
| Export / import | Import scene/JSON/image | Missing | No importer or file input. |
| Collaboration | Create and committed move/resize sync | Half-baked | `draw()` + WS `draw`/`shape-moving`/`update-shape`, persisted through `Chat`; no authz/validation, versioning, acknowledgement, conflict handling, or delete sync. |
| Collaboration | Live drawing preview | Half-baked | WS relay and one `collaboratorPreviewRef`; concurrent authors overwrite each other and no throttling/backpressure. |
| Collaboration | Public/private/view/edit access modes | Half-baked | `schema.prisma`, HTTP chat read/admin PATCH, `Canvas` UI, and WS join/edit checks enforce basic modes. Existing viewers are not disconnected when a room becomes private, and the model still lacks participant/member authorization. |
| Collaboration | Presence / cursors / participant list | Half-baked | WS `handleJoin()` sends room count and join/leave messages; client only shows toast, no cursor or participant UI. |
| Collaboration | Room join/leave notices | Done | `handleJoin()` and `socket.close` broadcast `system`; `Canvas` displays toast. |
| Collaboration | Reconnect and document catch-up | Half-baked | Provider requests reconnect; no resync protocol after missed events, and initial shapes are loaded separately over HTTP. |
| Shortcuts | Tool hotkeys, escape, delete, selection/history/clipboard keys | Missing | No canvas keydown handler or shortcut map in the drawing components. |

## 3. Bugs, bad patterns, and architecture blockers

1. **WebSocket tokens are now short-lived and scoped, but query-string transport remains exposed to infrastructure logs.** `POST /ws-token` issues a five-minute-purpose token from the HttpOnly-authenticated API; `WebSocketContextProvider` requests a fresh token for each connection/reconnect, and `authenticateUser()` requires the websocket purpose. Configure reverse-proxy/access logs to avoid recording query strings, or move to a transport that avoids URL credentials.
2. **WebSocket validation and room access checks are improved but not comprehensive.** `apps/ws-server/src/index.ts` catches malformed JSON, validates shape and access-mode payloads, blocks private joins, and checks edit permissions for create/move/resize/preview and admin-only access updates. Remaining gaps include origin checks, message size/rate limits, validation of every event envelope, serialized async message handling, and explicit participant authorization. Switching rooms removes the old socket membership but does not broadcast a leave notice.
3. **HTTP authorization still needs review.** Room deletion now checks ownership, private chat reads remain guarded, and the WS server applies room mode checks. There is no invite/member authorization model for authenticated users, and authorization behavior should remain consistent if new HTTP mutation endpoints are added.
4. **Refresh rotation and 403 handling were corrected.** `/refresh` now hashes the newly issued refresh token and applies the configured cookie options; the Axios interceptor refreshes on 401 only. These should be covered by auth-flow verification before release.
5. **State ownership is split and mutable.** `draw()` closes over selection/action state while `Canvas` mutates the same shapes array directly. Server events replace array entries without reconciling local gesture/selection state. There is no single source for renderer/UI/history/collaboration, making styles, undo, multi-select, and conflict handling risky to add.
6. **Drawing lifecycle/render assumptions are fragile.** Canvas dimensions use `window` in JSX and are not updated on viewport changes; there is no DPR scaling. Input is mouse-only and listeners are attached to the canvas without pointer capture, so leaving the element can strand gestures. No camera transform means pan/zoom would require coordinated rewrites of drawing, rendering, selection, and hit-testing.
7. **Geometry is inconsistent.** Line and triangle selection use AABB instead of geometric distance/containment. Ellipse hit-testing selects its interior although only the outline is drawn. `resizeShape()` writes normalized min/max endpoints for lines, which can flip a diagonal's orientation; corner handles do not switch when dragged across the opposite edge. Rectangles can retain negative width/height and render, but subsequent resize normalization changes their representation.
8. **Persistence schema encodes a drawing as chat text.** `Chat.message` is opaque JSON, `shapeId` is globally unique (colliding IDs across rooms cannot be represented), and there is no scene revision, order, tombstone, style index, transaction log, or optimistic concurrency check. `findMany()` has no explicit ordering contract, so persisted rendering order is not robust.
9. **Collaboration can diverge silently.** Transient geometry is broadcast before DB commit; clients receive no commit acknowledgement or authoritative correction. Concurrent writes are last-arrival wins; no revisions/locks/operation sequencing exist. A single preview ref causes users to erase each other's preview state. A WS disconnect has no event replay/catch-up beyond a fresh HTTP load on a page reload.
10. **Package boundaries are incomplete for the editor domain.** `packages/common/src/types.ts` validates auth/room forms but defines no shared shape or WS event schemas, despite being available to both apps. The client, HTTP server, and WS server consequently have no common contract for scene elements and events.

## 4. Recommended build order

The first security/stability slice has been started: scoped WebSocket tokens, shape/access-mode validation, server-side room edit checks, owner-only HTTP room deletion, refresh rotation fixes, and 401-only refresh retry are now in the working tree. Remaining work in phase 1 includes origin/size/rate controls and full event validation.

1. **Secure and stabilize the current vertical slice.** Fix identity/token flow; enforce room membership and access modes server-side for every WS event; validate message/shape schemas and catch malformed frames; authorize HTTP room deletion; correct refresh rotation/cookies and stop refreshing on authorization 403s. Add explicit behavior for repeated room joins and error responses. Treat this as prerequisite to exposing collaboration.
2. **Define the document contract and state owner.** Add shared versioned shape/event schemas in `packages/common`; design shape persistence with per-room IDs, explicit order, revisions and deletion semantics. Replace mutable array/closure state with a central scene/app state and command boundary. Make server mutations authoritative and reconcile local updates.
3. **Repair canvas foundation and geometry.** Introduce a camera transform plus scene/screen coordinate helpers, responsive ResizeObserver/DPR sizing, pointer events/capture, and accurate shape-specific hit tests. Fix line/triangle bounds and resize semantics. Keep selection and preview rendering derived from central state.
4. **Core editing loop.** Implement selection polish (multi-select, marquee, accurate handles/cursors, delete), then undo/redo over document commands and shortcuts. Add clipboard copy/cut/paste/duplicate against the same command model. These primitives unblock later tools and reduce duplicated mutation paths.
5. **Navigation and stacking.** Add pan/zoom controls and fit/reset; then explicit z-order operations stored and synchronized as document commands. Add grid/smart snapping after scene coordinates and transforms are stable.
6. **Style system and tools.** Extend the model and renderer for stroke/fill/width/style/opacity/roughness, add the selected-element style panel and theme/background control. Implement tools in dependency order: diamond, arrow, free draw, text, image, eraser; then frames and laser pointer. Tool-specific geometry/editing should use the shared scene, hit-test, and history APIs.
7. **Interchange and collaboration polish.** Define a stable full-scene format, then implement JSON import/export and PNG/SVG export. Upgrade collaboration with per-user previews/cursors/presence, throttling, reconnect resync, version conflict policy, and batched persistence; add collaborative deletion/reorder/style/group operations through validated events.

This ordering puts security and the scene model ahead of features that depend on reliable edits, replay, and coordinate transforms. Feature completeness should be reassessed against a named Excalidraw release if strict parity is required; this matrix covers the requested editor categories and their common user-facing capabilities.
