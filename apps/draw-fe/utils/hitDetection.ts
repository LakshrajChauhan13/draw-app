import { Shapes } from "@/draw";

export type ResizeHandle = "nw" | "ne" | "sw" | "se";

export type BoundingBox = {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
};

export const HANDLE_SIZE = 8;
export const SELECTION_PADDING = 6;

// Normalizes any shape into { minX, maxX, minY, maxY } even if drawn backwards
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

// Combined bounding box for multi-selected shapes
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

// Used by marquee drag-box selection
export function doesShapeIntersectBox(shape: Shapes, box: BoundingBox): boolean {
    const b = getShapeBounds(shape);
    return !(
        b.maxX < box.minX ||
        b.minX > box.maxX ||
        b.maxY < box.minY ||
        b.minY > box.maxY
    );
}

// Shortest distance from point (px, py) to line segment (x1, y1)-(x2, y2)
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

// Checks if world point (x, y) hits any of the 4 corner handles (zoom-aware)
export function getResizeHandleAtPosition(
    x: number,
    y: number,
    shape: Shapes,
    scale: number = 1
): ResizeHandle | null {
    const { minX, maxX, minY, maxY } = getShapeBounds(shape);
    const padding = SELECTION_PADDING / scale;
    const hitRadius = HANDLE_SIZE / scale;

    const left = minX - padding;
    const right = maxX + padding;
    const top = minY - padding;
    const bottom = maxY + padding;

    const handles: { name: ResizeHandle; hx: number; hy: number }[] = [
        { name: "nw", hx: left, hy: top },
        { name: "ne", hx: right, hy: top },
        { name: "sw", hx: left, hy: bottom },
        { name: "se", hx: right, hy: bottom },
    ];

    for (const h of handles) {
        if (Math.abs(x - h.hx) <= hitRadius && Math.abs(y - h.hy) <= hitRadius) {
            return h.name;
        }
    }

    return null;
}

export const getShapeAtPosition = (
    x: number,
    y: number,
    shapes: Shapes[],
    scale: number = 1
): Shapes | null => {
    const strokeThreshold = 8 / scale;

    for (let i = shapes.length - 1; i >= 0; i--) {
        const shape = shapes[i];

        switch (shape.type) {
            case "rect":
            case "text": {
                const { minX, maxX, minY, maxY } = getShapeBounds(shape);
                if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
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

                const dx = Math.pow((x - centerX) / radiusX, 2);
                const dy = Math.pow((y - centerY) / radiusY, 2);

                if (dx + dy <= 1) {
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

                if (Math.abs(x - centerX) / radiusX + Math.abs(y - centerY) / radiusY <= 1) {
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
                if (dist <= strokeThreshold) {
                    return shape;
                }
                break;
            }
            case "freedraw": {
                const { minX, maxX, minY, maxY } = getShapeBounds(shape);
                if (
                    x < minX - strokeThreshold ||
                    x > maxX + strokeThreshold ||
                    y < minY - strokeThreshold ||
                    y > maxY + strokeThreshold
                ) {
                    break;
                }

                const pts = shape.points;
                if (pts.length === 1) {
                    if (Math.hypot(x - pts[0].x, y - pts[0].y) <= strokeThreshold) {
                        return shape;
                    }
                    break;
                }

                for (let j = 0; j < pts.length - 1; j++) {
                    const dist = distanceToSegment(
                        x,
                        y,
                        pts[j].x,
                        pts[j].y,
                        pts[j + 1].x,
                        pts[j + 1].y
                    );
                    if (dist <= strokeThreshold) {
                        return shape;
                    }
                }
                break;
            }
            case "triangle": {
                const { minX, maxX, minY, maxY } = getShapeBounds(shape);
                if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
                    return shape;
                }
                break;
            }
        }
    }
    return null;
};