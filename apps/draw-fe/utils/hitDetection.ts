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

export function getCursorForHandle(handle: ResizeHandle): string {
    switch (handle) {
        case "nw":
        case "se":
            return "nwse-resize";
        case "ne":
        case "sw":
            return "nesw-resize";
        case "n":
        case "s":
            return "ns-resize";
        case "e":
        case "w":
            return "ew-resize";
    }
}

export function getShapeBounds(shape: Shapes): BoundingBox {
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

// Active only when a shape/group is ALREADY selected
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

// Checks 4 corner handles first, then all 4 edges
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

        switch (shape.type) {
            case "text": {
                const { minX, maxX, minY, maxY } = getShapeBounds(shape);
                if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
                    return shape;
                }
                break;
            }
            case "rect": {
                const { minX, maxX, minY, maxY } = getShapeBounds(shape);
                const inOuter =
                    x >= minX - threshold &&
                    x <= maxX + threshold &&
                    y >= minY - threshold &&
                    y <= maxY + threshold;
                if (!inOuter) break;

                if (filled) return shape;

                // Hollow rect: only hit the border, leave empty interior clickable for marquee
                const inInner =
                    x > minX + threshold &&
                    x < maxX - threshold &&
                    y > minY + threshold &&
                    y < maxY - threshold;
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
                    Math.pow((x - centerX) / outerRx, 2) +
                        Math.pow((y - centerY) / outerRy, 2) <=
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
                    Math.pow((x - centerX) / innerRx, 2) +
                        Math.pow((y - centerY) / innerRy, 2) <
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
                    ([x1, y1, x2, y2]) => distanceToSegment(x, y, x1, y1, x2, y2) <= threshold
                );
                if (onEdge) return shape;

                if (
                    filled &&
                    Math.abs(x - centerX) / radiusX + Math.abs(y - centerY) / radiusY <= 1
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
                    distanceToSegment(x, y, topX, topY, brX, brY) <= threshold ||
                    distanceToSegment(x, y, brX, brY, blX, blY) <= threshold ||
                    distanceToSegment(x, y, blX, blY, topX, topY) <= threshold;
                if (onEdge) return shape;

                if (filled && isPointInTriangle(x, y, topX, topY, brX, brY, blX, blY)) {
                    return shape;
                }
                break;
            }
            case "line":
            case "arrow": {
                const dist = distanceToSegment(
                    x,
                    y,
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
                const { minX, maxX, minY, maxY } = getShapeBounds(shape);
                if (
                    x < minX - threshold ||
                    x > maxX + threshold ||
                    y < minY - threshold ||
                    y > maxY + threshold
                ) {
                    break;
                }

                const pts = shape.points;
                if (pts.length === 1) {
                    if (Math.hypot(x - pts[0]!.x, y - pts[0]!.y) <= threshold) {
                        return shape;
                    }
                    break;
                }

                for (let j = 0; j < pts.length - 1; j++) {
                    const dist = distanceToSegment(
                        x,
                        y,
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