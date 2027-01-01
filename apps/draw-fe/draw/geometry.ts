import {
    BoundingBox,
    getUnrotatedShapeBounds,
    ResizeHandle,
    rotatePoint,
} from "@/utils/hitDetection";
import {
    DEFAULT_FONT_SIZE,
    FontFamily,
    getFontFamilyCSS,
    MAX_FONT_SIZE,
    MIN_FONT_SIZE,
    normalizeAngle,
    Point,
    Shapes,
} from "./types";

export function getOutermostGroupId(shape: Shapes): string | null {
    const ids = shape.groupIds;
    if (!ids || ids.length === 0) return null;
    return ids[ids.length - 1] ?? null;
}

// Remaps groupIds when duplicating/pasting so clones form an independent group
export function remapGroupIds(shapes: Shapes[]) {
    const idMap = new Map<string, string>();
    for (const s of shapes) {
        if (!s.groupIds || s.groupIds.length === 0) continue;
        s.groupIds = s.groupIds.map((oldId) => {
            let nextId = idMap.get(oldId);
            if (!nextId) {
                nextId = crypto.randomUUID();
                idMap.set(oldId, nextId);
            }
            return nextId;
        });
    }
}

export function translateShape(shape: Shapes, dx: number, dy: number) {
    if (shape.type === "freedraw") {
        for (const p of shape.points) {
            p.x += dx;
            p.y += dy;
        }
        return;
    }

    shape.startX += dx;
    shape.startY += dy;

    if (
        shape.type === "circle" ||
        shape.type === "diamond" ||
        shape.type === "line" ||
        shape.type === "arrow" ||
        shape.type === "triangle"
    ) {
        shape.endX += dx;
        shape.endY += dy;
    }
}

export function rotateShapeAroundPivot(orig: Shapes, pivot: Point, deltaAngle: number): Shapes {
    const copy = structuredClone(orig);
    const origAngle = orig.angle ?? 0;
    const ub = getUnrotatedShapeBounds(orig);
    const cx = (ub.minX + ub.maxX) / 2;
    const cy = (ub.minY + ub.maxY) / 2;

    const newCenter = rotatePoint(cx, cy, pivot.x, pivot.y, deltaAngle);
    translateShape(copy, newCenter.x - cx, newCenter.y - cy);
    copy.angle = normalizeAngle(origAngle + deltaAngle);
    return copy;
}

export function measureTextBounds(
    ctx: CanvasRenderingContext2D,
    text: string,
    fontSize: number,
    fontFamily: FontFamily = "sans"
) {
    ctx.save();
    ctx.font = `${fontSize}px ${getFontFamilyCSS(fontFamily)}`;
    const lines = text.split("\n");
    let maxWidth = 0;
    for (const line of lines) {
        const w = ctx.measureText(line).width;
        if (w > maxWidth) maxWidth = w;
    }
    ctx.restore();

    const lineHeight = fontSize * 1.25;
    return {
        width: Math.max(maxWidth, fontSize * 0.6),
        height: Math.max(lines.length * lineHeight, lineHeight),
    };
}

export function resizeShapeFromSnapshot(
    ctx: CanvasRenderingContext2D,
    target: Shapes,
    orig: Shapes,
    initBounds: BoundingBox,
    initAngle: number,
    handle: ResizeHandle,
    mouseX: number,
    mouseY: number,
    isSingle: boolean
) {
    const oldCx = (initBounds.minX + initBounds.maxX) / 2;
    const oldCy = (initBounds.minY + initBounds.maxY) / 2;

    let effectiveMouseX = mouseX;
    let effectiveMouseY = mouseY;
    if (isSingle && initAngle !== 0) {
        const localMouse = rotatePoint(mouseX, mouseY, oldCx, oldCy, -initAngle);
        effectiveMouseX = localMouse.x;
        effectiveMouseY = localMouse.y;
    }

    let x1 = initBounds.minX;
    let x2 = initBounds.maxX;
    let y1 = initBounds.minY;
    let y2 = initBounds.maxY;

    if (handle.includes("w")) x1 = effectiveMouseX;
    if (handle.includes("e")) x2 = effectiveMouseX;
    if (handle.includes("n")) y1 = effectiveMouseY;
    if (handle.includes("s")) y2 = effectiveMouseY;

    const oldW = initBounds.maxX - initBounds.minX;
    const oldH = initBounds.maxY - initBounds.minY;
    const newW = x2 - x1;
    const newH = y2 - y1;

    const mapX = (px: number) => (oldW === 0 ? x1 : x1 + ((px - initBounds.minX) / oldW) * newW);
    const mapY = (py: number) => (oldH === 0 ? y1 : y1 + ((py - initBounds.minY) / oldH) * newH);

    const applyRotatedAnchorCompensation = () => {
        if (!isSingle || initAngle === 0) return;
        const newUb = getUnrotatedShapeBounds(target);
        const newLocalCx = (newUb.minX + newUb.maxX) / 2;
        const newLocalCy = (newUb.minY + newUb.maxY) / 2;
        const newWorldCenter = rotatePoint(newLocalCx, newLocalCy, oldCx, oldCy, initAngle);
        translateShape(target, newWorldCenter.x - newLocalCx, newWorldCenter.y - newLocalCy);
    };

    // Multi-select group containing an already-rotated child
    if (!isSingle && (orig.angle ?? 0) !== 0) {
        const origUb = getUnrotatedShapeBounds(orig);
        const origCx = (origUb.minX + origUb.maxX) / 2;
        const origCy = (origUb.minY + origUb.maxY) / 2;
        const nextCx = mapX(origCx);
        const nextCy = mapY(origCy);

        const sx = Math.abs(newW) / Math.max(oldW, 1);
        const sy = Math.abs(newH) / Math.max(oldH, 1);
        const scaleFactor =
            handle === "e" || handle === "w"
                ? sx
                : handle === "n" || handle === "s"
                  ? sy
                  : (sx + sy) / 2;

        const scalePoint = (px: number, py: number) => ({
            x: nextCx + (px - origCx) * scaleFactor,
            y: nextCy + (py - origCy) * scaleFactor,
        });

        const flippedOdd = (newW < 0) !== (newH < 0);
        target.angle = flippedOdd ? normalizeAngle(-(orig.angle ?? 0)) : orig.angle;

        if (target.type === "rect" && orig.type === "rect") {
            const w = Math.abs(orig.width) * scaleFactor;
            const h = Math.abs(orig.height) * scaleFactor;
            target.startX = nextCx - w / 2;
            target.startY = nextCy - h / 2;
            target.width = w;
            target.height = h;
            return;
        }
        if (target.type === "text" && orig.type === "text") {
            const nextFontSize = Math.max(
                MIN_FONT_SIZE,
                Math.min(MAX_FONT_SIZE, (orig.fontSize ?? DEFAULT_FONT_SIZE) * Math.max(scaleFactor, 0.1))
            );
            const { width, height } = measureTextBounds(
                ctx,
                orig.text,
                nextFontSize,
                orig.fontFamily ?? "sans"
            );
            target.fontSize = nextFontSize;
            target.width = width;
            target.height = height;
            target.startX = nextCx - width / 2;
            target.startY = nextCy - height / 2;
            return;
        }
        if (target.type === "freedraw" && orig.type === "freedraw") {
            target.points = orig.points.map((p) => scalePoint(p.x, p.y));
            return;
        }
        if (
            (target.type === "circle" && orig.type === "circle") ||
            (target.type === "diamond" && orig.type === "diamond") ||
            (target.type === "line" && orig.type === "line") ||
            (target.type === "arrow" && orig.type === "arrow") ||
            (target.type === "triangle" && orig.type === "triangle")
        ) {
            const p1 = scalePoint(orig.startX, orig.startY);
            const p2 = scalePoint(orig.endX, orig.endY);
            target.startX = p1.x;
            target.startY = p1.y;
            target.endX = p2.x;
            target.endY = p2.y;
            return;
        }
    }

    if (target.type === "rect" && orig.type === "rect") {
        const p1x = mapX(orig.startX);
        const p1y = mapY(orig.startY);
        const p2x = mapX(orig.startX + orig.width);
        const p2y = mapY(orig.startY + orig.height);

        target.startX = Math.min(p1x, p2x);
        target.startY = Math.min(p1y, p2y);
        target.width = Math.abs(p2x - p1x);
        target.height = Math.abs(p2y - p1y);
        applyRotatedAnchorCompensation();
        return;
    }

    if (target.type === "text" && orig.type === "text") {
        const ratio =
            handle === "e" || handle === "w"
                ? Math.abs(newW) / Math.max(oldW, 1)
                : Math.abs(newH) / Math.max(oldH, 1);

        const nextFontSize = Math.max(
            MIN_FONT_SIZE,
            Math.min(MAX_FONT_SIZE, (orig.fontSize ?? DEFAULT_FONT_SIZE) * Math.max(ratio, 0.1))
        );
        const { width, height } = measureTextBounds(
            ctx,
            orig.text,
            nextFontSize,
            orig.fontFamily ?? "sans"
        );

        target.fontSize = nextFontSize;
        target.width = width;
        target.height = height;

        if (isSingle) {
            const flippedX = x2 < x1;
            const flippedY = y2 < y1;

            if (handle.includes("w")) {
                target.startX = flippedX ? initBounds.maxX : initBounds.maxX - width;
            } else if (handle.includes("e")) {
                target.startX = flippedX ? initBounds.minX - width : initBounds.minX;
            } else {
                target.startX = orig.startX;
            }

            if (handle.includes("n")) {
                target.startY = flippedY ? initBounds.maxY : initBounds.maxY - height;
            } else if (handle.includes("s")) {
                target.startY = flippedY ? initBounds.minY - height : initBounds.minY;
            } else {
                target.startY = orig.startY;
            }

            applyRotatedAnchorCompensation();
            return;
        }

        const p1x = mapX(orig.startX);
        const p1y = mapY(orig.startY);
        const p2x = mapX(orig.startX + orig.width);
        const p2y = mapY(orig.startY + orig.height);

        target.startX = Math.min(p1x, p2x);
        target.startY = Math.min(p1y, p2y);
        return;
    }

    if (target.type === "freedraw" && orig.type === "freedraw") {
        target.points = orig.points.map((p) => ({
            x: mapX(p.x),
            y: mapY(p.y),
        }));
        applyRotatedAnchorCompensation();
        return;
    }

    if (
        (target.type === "circle" && orig.type === "circle") ||
        (target.type === "diamond" && orig.type === "diamond") ||
        (target.type === "line" && orig.type === "line") ||
        (target.type === "arrow" && orig.type === "arrow") ||
        (target.type === "triangle" && orig.type === "triangle")
    ) {
        target.startX = mapX(orig.startX);
        target.startY = mapY(orig.startY);
        target.endX = mapX(orig.endX);
        target.endY = mapY(orig.endY);
        applyRotatedAnchorCompensation();
    }
}