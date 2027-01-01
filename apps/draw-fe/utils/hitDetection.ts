import { Shapes } from "@/draw";

export type ResizeHandle = "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";

export type BoundingBox = {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
};

export const HANDLE_SIZE = 8;
export const SELECTION_PADDING = 6;
export const ROTATE_HANDLE_OFFSET = 24;
export const ROTATE_HANDLE_RADIUS = 5;

export function rotatePoint(
    px: number,
    py: number,
    cx: number,
    cy: number,
    angle: number
): { x: number; y: number } {
    if (!angle) return { x: px, y: py };
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const dx = px - cx;
    const dy = py - cy;
    return {
        x: cx + dx * cos - dy * sin,
        y: cy + dx * sin + dy * cos,
    };
}

// Returns the accurate resize cursor accounting for the shape's current rotation angle
export function getCursorForHandle(handle: ResizeHandle, angle: number = 0): string {
    const baseDegMap: Record<ResizeHandle, number> = {
        n: 0,
        ne: 45,
        e: 90,
        se: 135,
        s: 180,
        sw: 225,
        w: 270,
        nw: 315,
    };

    const totalDeg = (baseDegMap[handle] + (angle * 180) / Math.PI) % 180;
    const normalized = totalDeg < 0 ? totalDeg + 180 : totalDeg;
    const sector = Math.round(normalized / 45) % 4;

    switch (sector) {
        case 0:
            return "ns-resize";
        case 1:
            return "nesw-resize";
        case 2:
            return "ew-resize";
        default:
            return "nwse-resize";
    }
}

// Unrotated local bounding box (used as the shape's rotation pivot & rotated selection box)
export function getUnrotatedShapeBounds(shape: Shapes): BoundingBox {
    if (shape.type === "rect" || shape.type === "text") {
        return {
            minX: Math.min(shape.startX, shape.startX + shape.width),
            maxX: Math.max(shape.startX, shape.startX + shape.width),
            minY: Math.min(shape.startY, shape.startY + shape.height),
            maxY: Math.max(shape.startY, shape.startY + shape.height),
        };
    }

    if (shape.type === "freedraw") {
        if (shape.points.length === 0) {
            return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
        }
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const p of shape.points) {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
        }
        return { minX, maxX, minY, maxY };
    }

    return {
        minX: Math.min(shape.startX, shape.endX),
        maxX: Math.max(shape.startX, shape.endX),
        minY: Math.min(shape.startY, shape.endY),
        maxY: Math.max(shape.startY, shape.endY),
    };
}

function boundsFromPoints(pts: { x: number; y: number }[]): BoundingBox {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }
    return { minX, maxX, minY, maxY };
}

// World-space axis-aligned bounding box (exact for both unrotated and rotated shapes)
export function getShapeBounds(shape: Shapes): BoundingBox {
    const ub = getUnrotatedShapeBounds(shape);
    const angle = shape.angle ?? 0;
    if (!angle) return ub;

    const cx = (ub.minX + ub.maxX) / 2;
    const cy = (ub.minY + ub.maxY) / 2;

    if (shape.type === "circle") {
        const rx = (ub.maxX - ub.minX) / 2;
        const ry = (ub.maxY - ub.minY) / 2;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const halfW = Math.hypot(rx * cos, ry * sin);
        const halfH = Math.hypot(rx * sin, ry * cos);
        return {
            minX: cx - halfW,
            maxX: cx + halfW,
            minY: cy - halfH,
            maxY: cy + halfH,
        };
    }

    if (shape.type === "diamond") {
        return boundsFromPoints([
            rotatePoint(cx, shape.startY, cx, cy, angle),
            rotatePoint(shape.endX, cy, cx, cy, angle),
            rotatePoint(cx, shape.endY, cx, cy, angle),
            rotatePoint(shape.startX, cy, cx, cy, angle),
        ]);
    }

    if (shape.type === "triangle") {
        return boundsFromPoints([
            rotatePoint((shape.startX + shape.endX) / 2, shape.startY, cx, cy, angle),
            rotatePoint(shape.endX, shape.endY, cx, cy, angle),
            rotatePoint(shape.startX, shape.endY, cx, cy, angle),
        ]);
    }

    if (shape.type === "line" || shape.type === "arrow") {
        return boundsFromPoints([
            rotatePoint(shape.startX, shape.startY, cx, cy, angle),
            rotatePoint(shape.endX, shape.endY, cx, cy, angle),
        ]);
    }

    if (shape.type === "freedraw" && shape.points.length > 0) {
        return boundsFromPoints(shape.points.map((p) => rotatePoint(p.x, p.y, cx, cy, angle)));
    }

    return boundsFromPoints([
        rotatePoint(ub.minX, ub.minY, cx, cy, angle),
        rotatePoint(ub.maxX, ub.minY, cx, cy, angle),
        rotatePoint(ub.maxX, ub.maxY, cx, cy, angle),
        rotatePoint(ub.minX, ub.maxY, cx, cy, angle),
    ]);
}

export function getCombinedBounds(shapes: Shapes[]): BoundingBox | null {
    if (shapes.length === 0) return null;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const s of shapes) {
        const b = getShapeBounds(s);
        if (b.minX < minX) minX = b.minX;
        if (b.maxX > maxX) maxX = b.maxX;
        if (b.minY < minY) minY = b.minY;
        if (b.maxY > maxY) maxY = b.maxY;
    }

    return { minX, maxX, minY, maxY };
}

// Excalidraw marquee rule: shape must be completely enclosed inside the drag box
export function isShapeContainedInBox(shape: Shapes, box: BoundingBox): boolean {
    const b = getShapeBounds(shape);
    return (
        b.minX >= box.minX &&
        b.maxX <= box.maxX &&
        b.minY >= box.minY &&
        b.maxY <= box.maxY
    );
}

export function doesShapeIntersectBox(shape: Shapes, box: BoundingBox): boolean {
    const b = getShapeBounds(shape);
    return !(
        b.maxX < box.minX ||
        b.minX > box.maxX ||
        b.maxY < box.minY ||
        b.minY > box.maxY
    );
}

// Active only when a shape/group is ALREADY selected (expects local coords if shape is rotated)
export function isPointInSelectionBox(
    x: number,
    y: number,
    bounds: BoundingBox,
    scale: number = 1
): boolean {
    const padding = SELECTION_PADDING / scale;
    return (
        x >= bounds.minX - padding &&
        x <= bounds.maxX + padding &&
        y >= bounds.minY - padding &&
        y <= bounds.maxY + padding
    );
}

// Hit-tests the top-center circular rotation handle (expects local coords if shape is rotated)
export function isPointOnRotationHandle(
    x: number,
    y: number,
    bounds: BoundingBox,
    scale: number = 1
): boolean {
    const padding = SELECTION_PADDING / scale;
    const midX = (bounds.minX + bounds.maxX) / 2;
    const handleY = bounds.minY - padding - ROTATE_HANDLE_OFFSET / scale;
    const hitRadius = (ROTATE_HANDLE_RADIUS + 5) / scale;
    return Math.hypot(x - midX, y - handleY) <= hitRadius;
}

// Checks 4 corner handles first, then all 4 edges (expects local coords if shape is rotated)
export function getResizeHandleAtPosition(
    x: number,
    y: number,
    bounds: BoundingBox,
    scale: number = 1
): ResizeHandle | null {
    const padding = SELECTION_PADDING / scale;
    const cornerRadius = HANDLE_SIZE / scale;
    const edgeTolerance = 6 / scale;

    const left = bounds.minX - padding;
    const right = bounds.maxX + padding;
    const top = bounds.minY - padding;
    const bottom = bounds.maxY + padding;

    const corners: { name: ResizeHandle; hx: number; hy: number }[] = [
        { name: "nw", hx: left, hy: top },
        { name: "ne", hx: right, hy: top },
        { name: "sw", hx: left, hy: bottom },
        { name: "se", hx: right, hy: bottom },
    ];

    for (const c of corners) {
        if (Math.abs(x - c.hx) <= cornerRadius && Math.abs(y - c.hy) <= cornerRadius) {
            return c.name;
        }
    }

    if (x >= left && x <= right && Math.abs(y - top) <= edgeTolerance) return "n";
    if (x >= left && x <= right && Math.abs(y - bottom) <= edgeTolerance) return "s";
    if (y >= top && y <= bottom && Math.abs(x - left) <= edgeTolerance) return "w";
    if (y >= top && y <= bottom && Math.abs(x - right) <= edgeTolerance) return "e";

    return null;
}

function distanceToSegment(
    px: number,
    py: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number
): number {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSq = dx * dx + dy * dy;

    if (lengthSq === 0) {
        return Math.hypot(px - x1, py - y1);
    }

    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSq));
    const projX = x1 + t * dx;
    const projY = y1 + t * dy;
    return Math.hypot(px - projX, py - projY);
}

function crossSign(
    p1x: number,
    p1y: number,
    p2x: number,
    p2y: number,
    p3x: number,
    p3y: number
): number {
    return (p1x - p3x) * (p2y - p3y) - (p2x - p3x) * (p1y - p3y);
}

function isPointInTriangle(
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number
): boolean {
    const d1 = crossSign(px, py, ax, ay, bx, by);
    const d2 = crossSign(px, py, bx, by, cx, cy);
    const d3 = crossSign(px, py, cx, cy, ax, ay);
    const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
    const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(hasNeg && hasPos);
}

function isFilledShape(shape: Shapes): boolean {
    return Boolean(shape.backgroundColor && shape.backgroundColor !== "transparent");
}

export const getShapeAtPosition = (
    x: number,
    y: number,
    shapes: Shapes[],
    scale: number = 1
): Shapes | null => {
    for (let i = shapes.length - 1; i >= 0; i--) {
        const shape = shapes[i]!;
        const threshold = Math.max(8 / scale, (shape.strokeWidth ?? 1.5) / 2 + 4 / scale);
        const filled = isFilledShape(shape);
        const ub = getUnrotatedShapeBounds(shape);

        // Map world pointer into the shape's unrotated local coordinate space
        const angle = shape.angle ?? 0;
        let lx = x;
        let ly = y;
        if (angle !== 0) {
            const cx = (ub.minX + ub.maxX) / 2;
            const cy = (ub.minY + ub.maxY) / 2;
            const local = rotatePoint(x, y, cx, cy, -angle);
            lx = local.x;
            ly = local.y;
        }

        switch (shape.type) {
            case "text": {
                const { minX, maxX, minY, maxY } = ub;
                if (lx >= minX && lx <= maxX && ly >= minY && ly <= maxY) {
                    return shape;
                }
                break;
            }
            case "rect": {
                const { minX, maxX, minY, maxY } = ub;
                const inOuter =
                    lx >= minX - threshold &&
                    lx <= maxX + threshold &&
                    ly >= minY - threshold &&
                    ly <= maxY + threshold;
                if (!inOuter) break;

                if (filled) return shape;

                // Hollow rect: only hit the border, leave empty interior clickable for marquee
                const inInner =
                    lx > minX + threshold &&
                    lx < maxX - threshold &&
                    ly > minY + threshold &&
                    ly < maxY - threshold;
                if (!inInner) {
                    return shape;
                }
                break;
            }
            case "circle": {
                const centerX = (shape.startX + shape.endX) / 2;
                const centerY = (shape.startY + shape.endY) / 2;
                const radiusX = Math.abs(shape.endX - shape.startX) / 2;
                const radiusY = Math.abs(shape.endY - shape.startY) / 2;

                if (radiusX === 0 || radiusY === 0) break;

                const outerRx = radiusX + threshold;
                const outerRy = radiusY + threshold;
                const inOuter =
                    Math.pow((lx - centerX) / outerRx, 2) +
                        Math.pow((ly - centerY) / outerRy, 2) <=
                    1;
                if (!inOuter) break;

                if (filled) return shape;

                // Hollow ellipse: hit only the ring between inner and outer radii
                const innerRx = radiusX - threshold;
                const innerRy = radiusY - threshold;
                if (innerRx <= 0 || innerRy <= 0) {
                    return shape;
                }
                const inInner =
                    Math.pow((lx - centerX) / innerRx, 2) +
                        Math.pow((ly - centerY) / innerRy, 2) <
                    1;
                if (!inInner) {
                    return shape;
                }
                break;
            }
            case "diamond": {
                const centerX = (shape.startX + shape.endX) / 2;
                const centerY = (shape.startY + shape.endY) / 2;
                const radiusX = Math.abs(shape.endX - shape.startX) / 2;
                const radiusY = Math.abs(shape.endY - shape.startY) / 2;

                if (radiusX === 0 || radiusY === 0) break;

                const edges: [number, number, number, number][] = [
                    [centerX, shape.startY, shape.endX, centerY],
                    [shape.endX, centerY, centerX, shape.endY],
                    [centerX, shape.endY, shape.startX, centerY],
                    [shape.startX, centerY, centerX, shape.startY],
                ];
                const onEdge = edges.some(
                    ([x1, y1, x2, y2]) => distanceToSegment(lx, ly, x1, y1, x2, y2) <= threshold
                );
                if (onEdge) return shape;

                if (
                    filled &&
                    Math.abs(lx - centerX) / radiusX + Math.abs(ly - centerY) / radiusY <= 1
                ) {
                    return shape;
                }
                break;
            }
            case "triangle": {
                const topX = (shape.startX + shape.endX) / 2;
                const topY = shape.startY;
                const brX = shape.endX;
                const brY = shape.endY;
                const blX = shape.startX;
                const blY = shape.endY;

                const onEdge =
                    distanceToSegment(lx, ly, topX, topY, brX, brY) <= threshold ||
                    distanceToSegment(lx, ly, brX, brY, blX, blY) <= threshold ||
                    distanceToSegment(lx, ly, blX, blY, topX, topY) <= threshold;
                if (onEdge) return shape;

                if (filled && isPointInTriangle(lx, ly, topX, topY, brX, brY, blX, blY)) {
                    return shape;
                }
                break;
            }
            case "line":
            case "arrow": {
                const dist = distanceToSegment(
                    lx,
                    ly,
                    shape.startX,
                    shape.startY,
                    shape.endX,
                    shape.endY
                );
                if (dist <= threshold) {
                    return shape;
                }
                break;
            }
            case "freedraw": {
                const { minX, maxX, minY, maxY } = ub;
                if (
                    lx < minX - threshold ||
                    lx > maxX + threshold ||
                    ly < minY - threshold ||
                    ly > maxY + threshold
                ) {
                    break;
                }

                const pts = shape.points;
                if (pts.length === 1) {
                    if (Math.hypot(lx - pts[0]!.x, ly - pts[0]!.y) <= threshold) {
                        return shape;
                    }
                    break;
                }

                for (let j = 0; j < pts.length - 1; j++) {
                    const dist = distanceToSegment(
                        lx,
                        ly,
                        pts[j]!.x,
                        pts[j]!.y,
                        pts[j + 1]!.x,
                        pts[j + 1]!.y
                    );
                    if (dist <= threshold) {
                        return shape;
                    }
                }
                break;
            }
        }
    }
    return null;
};