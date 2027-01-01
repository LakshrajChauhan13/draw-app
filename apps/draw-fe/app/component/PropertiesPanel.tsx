"use client";

import { FillStyle, FontFamily, ShapeStyle, Shapes, StrokeStyle, TextAlign } from "@/draw";
import { ShapeType } from "./Canvas";
import { Separator } from "@/components/ui/separator";
import {
    AlignCenter,
    AlignLeft,
    AlignRight,
    ArrowDown,
    ArrowDownToLine,
    ArrowUp,
    ArrowUpToLine,
    Copy,
    Group,
    Lock,
    SlidersHorizontal,
    Trash2,
    Ungroup,
    Unlock,
    X,
} from "lucide-react";
import { useState } from "react";

const STROKE_COLORS = [
    "#ffffff",
    "#ef4444",
    "#f97316",
    "#eab308",
    "#22c55e",
    "#3b82f6",
    "#a855f7",
    "#ec4899",
];

const FILL_COLORS = [
    "transparent",
    "#ffffff",
    "#ef4444",
    "#f97316",
    "#eab308",
    "#22c55e",
    "#3b82f6",
    "#a855f7",
];

const FILL_STYLES: { label: string; value: FillStyle }[] = [
    { label: "Solid", value: "solid" },
    { label: "Translucent", value: "translucent" },
];

const STROKE_WIDTHS = [
    { label: "Thin", value: 1.5, barH: 2 },
    { label: "Bold", value: 3, barH: 3.5 },
    { label: "Extra", value: 5, barH: 5 },
];

const STROKE_STYLES: { label: string; value: StrokeStyle }[] = [
    { label: "Solid", value: "solid" },
    { label: "Dashed", value: "dashed" },
    { label: "Dotted", value: "dotted" },
];

const FONT_SIZES = [
    { label: "S", value: 16 },
    { label: "M", value: 20 },
    { label: "L", value: 28 },
    { label: "XL", value: 36 },
];

const FONT_FAMILIES: { label: string; value: FontFamily }[] = [
    { label: "Sans", value: "sans" },
    { label: "Hand", value: "hand" },
    { label: "Mono", value: "mono" },
];

const TEXT_ALIGNS: { value: TextAlign; icon: React.ReactNode }[] = [
    { value: "left", icon: <AlignLeft className="w-3.5 h-3.5" /> },
    { value: "center", icon: <AlignCenter className="w-3.5 h-3.5" /> },
    { value: "right", icon: <AlignRight className="w-3.5 h-3.5" /> },
];

interface PropertiesPanelProps {
    currentTool: ShapeType;
    activeStyle: ShapeStyle;
    selectedShapes: Shapes[];
    showPanel: boolean;
    canGroup: boolean;
    canUngroup: boolean;
    onStyleChange: (patch: Partial<ShapeStyle>) => void;
    onBringToFront: () => void;
    onBringForward: () => void;
    onSendBackward: () => void;
    onSendToBack: () => void;
    onDuplicate: () => void;
    onDelete: () => void;
    onToggleLock: () => void;
    onGroup: () => void;
    onUngroup: () => void;
}

export function PropertiesPanel({
    currentTool,
    activeStyle,
    selectedShapes,
    showPanel,
    canGroup,
    canUngroup,
    onStyleChange,
    onBringToFront,
    onBringForward,
    onSendBackward,
    onSendToBack,
    onDuplicate,
    onDelete,
    onToggleLock,
    onGroup,
    onUngroup,
}: PropertiesPanelProps) {
    const [compactExpanded, setCompactExpanded] = useState(false);

    if (!showPanel) return null;

    const target = selectedShapes[0];
    const currentStroke = target?.strokeColor ?? activeStyle.strokeColor;
    const currentFill = target?.backgroundColor ?? activeStyle.backgroundColor;
    const currentFillStyle = target?.fillStyle ?? activeStyle.fillStyle;
    const currentWidth = target?.strokeWidth ?? activeStyle.strokeWidth;
    const currentStrokeStyle = target?.strokeStyle ?? activeStyle.strokeStyle;
    const currentOpacity = target?.opacity ?? activeStyle.opacity;
    const currentRoundness = target?.roundness ?? activeStyle.roundness;

    const textTarget = target?.type === "text" ? target : undefined;
    const currentFontSize = textTarget?.fontSize ?? activeStyle.fontSize;
    const currentFontFamily = textTarget?.fontFamily ?? activeStyle.fontFamily;
    const currentTextAlign = textTarget?.textAlign ?? activeStyle.textAlign;

    const hasSelection = selectedShapes.length > 0;
    const allLocked = hasSelection && selectedShapes.every((s) => Boolean(s.locked));

    const isTextContext =
        currentTool === "text" || selectedShapes.some((s) => s.type === "text");
    const isOnlyText =
        (hasSelection && selectedShapes.every((s) => s.type === "text")) ||
        (!hasSelection && currentTool === "text");
    const supportsFill =
        !isOnlyText &&
        (!hasSelection ||
            selectedShapes.some((s) =>
                ["rect", "circle", "diamond", "triangle"].includes(s.type)
            ));
    const supportsRoundness =
        !hasSelection
            ? currentTool === "rect"
            : selectedShapes.some((s) => s.type === "rect");

    const panelBody = (
        <div className="flex flex-col gap-3.5 text-xs text-neutral-200">
            {allLocked ? (
                <div className="flex flex-col items-center gap-3 py-3 text-center">
                    <div className="h-9 w-9 rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-300 flex items-center justify-center">
                        <Lock className="w-4 h-4" />
                    </div>
                    <div>
                        <p className="font-medium text-neutral-100">Element locked</p>
                        <p className="text-[11px] text-neutral-400 mt-0.5">
                            Unlock to move, resize, style, or delete.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onToggleLock}
                        className="w-full h-8 rounded-lg bg-amber-500/20 border border-amber-500/50 text-amber-200 hover:bg-amber-500/30 flex items-center justify-center gap-1.5 font-medium cursor-pointer transition-all active:scale-95"
                    >
                        <Unlock className="w-3.5 h-3.5" />
                        <span>Unlock</span>
                    </button>
                </div>
            ) : (
                <>
                    {/* Stroke / Text Color */}
                    <div>
                        <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                            {isOnlyText ? "Text Color" : "Stroke"}
                        </p>
                        <div className="flex items-center gap-1.5 flex-wrap">
                            {STROKE_COLORS.map((color) => (
                                <button
                                    key={color}
                                    type="button"
                                    onClick={() => onStyleChange({ strokeColor: color })}
                                    style={{ backgroundColor: color }}
                                    className={`h-6 w-6 rounded-md border transition-all duration-150 cursor-pointer active:scale-95 ${
                                        currentStroke === color
                                            ? "ring-2 ring-blue-500 ring-offset-2 ring-offset-neutral-900 scale-105 border-white"
                                            : "border-neutral-700 hover:scale-105"
                                    }`}
                                    title={color}
                                />
                            ))}
                            <label
                                className="h-6 w-6 rounded-md border border-neutral-700 overflow-hidden cursor-pointer hover:scale-105 transition-transform ml-auto"
                                title="Custom color"
                                style={{
                                    background:
                                        "conic-gradient(#ef4444, #eab308, #22c55e, #3b82f6, #a855f7, #ef4444)",
                                }}
                            >
                                <input
                                    type="color"
                                    value={currentStroke.startsWith("#") ? currentStroke : "#ffffff"}
                                    onChange={(e) => onStyleChange({ strokeColor: e.target.value })}
                                    className="opacity-0 w-full h-full cursor-pointer"
                                />
                            </label>
                        </div>
                    </div>

                    {/* Background Fill */}
                    {supportsFill && (
                        <div>
                            <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                                Background
                            </p>
                            <div className="flex items-center gap-1.5 flex-wrap mb-2.5">
                                {FILL_COLORS.map((color) => (
                                    <button
                                        key={color}
                                        type="button"
                                        onClick={() => onStyleChange({ backgroundColor: color })}
                                        style={
                                            color === "transparent"
                                                ? {
                                                      backgroundImage:
                                                          "linear-gradient(45deg, #2a2a2a 25%, transparent 25%), linear-gradient(-45deg, #2a2a2a 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #2a2a2a 75%), linear-gradient(-45deg, transparent 75%, #2a2a2a 75%)",
                                                      backgroundSize: "8px 8px",
                                                      backgroundPosition: "0 0, 0 4px, 4px -4px, -4px 0px",
                                                  }
                                                : {
                                                      backgroundColor: color,
                                                      opacity: currentFillStyle === "translucent" ? 0.45 : 1,
                                                  }
                                        }
                                        className={`h-6 w-6 rounded-md border transition-all duration-150 cursor-pointer active:scale-95 ${
                                            currentFill === color
                                                ? "ring-2 ring-blue-500 ring-offset-2 ring-offset-neutral-900 scale-105 border-white"
                                                : "border-neutral-700 hover:scale-105"
                                        }`}
                                        title={color === "transparent" ? "Transparent" : color}
                                    />
                                ))}
                                <label
                                    className="h-6 w-6 rounded-md border border-neutral-700 overflow-hidden cursor-pointer hover:scale-105 transition-transform ml-auto"
                                    title="Custom background color"
                                    style={{
                                        background:
                                            "conic-gradient(#ef4444, #eab308, #22c55e, #3b82f6, #a855f7, #ef4444)",
                                    }}
                                >
                                    <input
                                        type="color"
                                        value={currentFill.startsWith("#") ? currentFill : "#3b82f6"}
                                        onChange={(e) => onStyleChange({ backgroundColor: e.target.value })}
                                        className="opacity-0 w-full h-full cursor-pointer"
                                    />
                                </label>
                            </div>

                            {currentFill !== "transparent" && (
                                <div className="grid grid-cols-2 gap-1.5">
                                    {FILL_STYLES.map((fs) => (
                                        <button
                                            key={fs.value}
                                            type="button"
                                            onClick={() => onStyleChange({ fillStyle: fs.value })}
                                            className={`h-7 rounded-lg border text-xs font-medium transition-all duration-150 cursor-pointer active:scale-95 ${
                                                currentFillStyle === fs.value
                                                    ? "bg-blue-600/25 border-blue-500 text-blue-300"
                                                    : "bg-neutral-800/70 border-neutral-800 hover:bg-neutral-800 text-neutral-300"
                                            }`}
                                        >
                                            {fs.label}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Text Typography Controls */}
                    {isTextContext && (
                        <>
                            <Separator className="bg-neutral-800" />
                            <div>
                                <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                                    Font Size
                                </p>
                                <div className="grid grid-cols-4 gap-1.5">
                                    {FONT_SIZES.map((fs) => (
                                        <button
                                            key={fs.label}
                                            type="button"
                                            onClick={() => onStyleChange({ fontSize: fs.value })}
                                            className={`h-7 rounded-lg border text-xs font-medium transition-all duration-150 cursor-pointer active:scale-95 ${
                                                Math.round(currentFontSize) === fs.value
                                                    ? "bg-blue-600/25 border-blue-500 text-blue-300"
                                                    : "bg-neutral-800/70 border-neutral-800 hover:bg-neutral-800 text-neutral-300"
                                            }`}
                                        >
                                            {fs.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div>
                                <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                                    Font Family
                                </p>
                                <div className="grid grid-cols-3 gap-1.5">
                                    {FONT_FAMILIES.map((ff) => (
                                        <button
                                            key={ff.value}
                                            type="button"
                                            onClick={() => onStyleChange({ fontFamily: ff.value })}
                                            className={`h-7 rounded-lg border text-xs font-medium transition-all duration-150 cursor-pointer active:scale-95 ${
                                                currentFontFamily === ff.value
                                                    ? "bg-blue-600/25 border-blue-500 text-blue-300"
                                                    : "bg-neutral-800/70 border-neutral-800 hover:bg-neutral-800 text-neutral-300"
                                            }`}
                                        >
                                            {ff.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div>
                                <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                                    Text Align
                                </p>
                                <div className="grid grid-cols-3 gap-1.5">
                                    {TEXT_ALIGNS.map((ta) => (
                                        <button
                                            key={ta.value}
                                            type="button"
                                            onClick={() => onStyleChange({ textAlign: ta.value })}
                                            className={`h-7 rounded-lg border flex items-center justify-center transition-all duration-150 cursor-pointer active:scale-95 ${
                                                currentTextAlign === ta.value
                                                    ? "bg-blue-600/25 border-blue-500 text-blue-300"
                                                    : "bg-neutral-800/70 border-neutral-800 hover:bg-neutral-800 text-neutral-300"
                                            }`}
                                            title={`Align ${ta.value}`}
                                        >
                                            {ta.icon}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </>
                    )}

                    {/* Stroke Width & Style */}
                    {!isOnlyText && (
                        <>
                            <Separator className="bg-neutral-800" />
                            <div>
                                <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                                    Stroke Width
                                </p>
                                <div className="grid grid-cols-3 gap-1.5">
                                    {STROKE_WIDTHS.map((w) => (
                                        <button
                                            key={w.label}
                                            type="button"
                                            onClick={() => onStyleChange({ strokeWidth: w.value })}
                                            className={`h-7 rounded-lg border flex items-center justify-center transition-all duration-150 cursor-pointer active:scale-95 ${
                                                currentWidth === w.value
                                                    ? "bg-blue-600/25 border-blue-500 text-blue-300"
                                                    : "bg-neutral-800/70 border-neutral-800 hover:bg-neutral-800"
                                            }`}
                                            title={w.label}
                                        >
                                            <span
                                                className="w-6 rounded-full bg-current"
                                                style={{ height: `${w.barH}px` }}
                                            />
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div>
                                <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                                    Stroke Style
                                </p>
                                <div className="grid grid-cols-3 gap-1.5">
                                    {STROKE_STYLES.map((st) => (
                                        <button
                                            key={st.value}
                                            type="button"
                                            onClick={() => onStyleChange({ strokeStyle: st.value })}
                                            className={`h-7 rounded-lg border text-xs font-medium transition-all duration-150 cursor-pointer active:scale-95 ${
                                                currentStrokeStyle === st.value
                                                    ? "bg-blue-600/25 border-blue-500 text-blue-300"
                                                    : "bg-neutral-800/70 border-neutral-800 hover:bg-neutral-800 text-neutral-300"
                                            }`}
                                        >
                                            {st.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </>
                    )}

                    {/* Corner Radius */}
                    {supportsRoundness && (
                        <div>
                            <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                                Edges
                            </p>
                            <div className="grid grid-cols-2 gap-1.5">
                                {[
                                    { label: "Sharp", value: 0 },
                                    { label: "Round", value: 12 },
                                ].map((opt) => (
                                    <button
                                        key={opt.label}
                                        type="button"
                                        onClick={() => onStyleChange({ roundness: opt.value })}
                                        className={`h-7 rounded-lg border text-xs font-medium transition-all duration-150 cursor-pointer active:scale-95 ${
                                            currentRoundness === opt.value
                                                ? "bg-blue-600/25 border-blue-500 text-blue-300"
                                                : "bg-neutral-800/70 border-neutral-800 hover:bg-neutral-800 text-neutral-300"
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Opacity Slider */}
                    <div>
                        <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-neutral-400 mb-1.5">
                            <span className="font-medium">Opacity</span>
                            <span className="font-mono text-neutral-300">
                                {Math.round(currentOpacity * 100)}%
                            </span>
                        </div>
                        <input
                            type="range"
                            min={10}
                            max={100}
                            step={5}
                            value={Math.round(currentOpacity * 100)}
                            onChange={(e) => onStyleChange({ opacity: Number(e.target.value) / 100 })}
                            className="w-full h-1.5 bg-neutral-800 rounded-lg accent-blue-500 cursor-pointer"
                        />
                    </div>

                    {/* Layering & Quick Actions */}
                    {hasSelection && (
                        <>
                            <Separator className="bg-neutral-800" />
                            <div>
                                <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                                    Layers
                                </p>
                                <div className="grid grid-cols-4 gap-1.5">
                                    <button
                                        type="button"
                                        onClick={onSendToBack}
                                        className="h-7 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Send to Back"
                                    >
                                        <ArrowDownToLine className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={onSendBackward}
                                        className="h-7 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Send Backward"
                                    >
                                        <ArrowDown className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={onBringForward}
                                        className="h-7 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Bring Forward"
                                    >
                                        <ArrowUp className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={onBringToFront}
                                        className="h-7 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center cursor-pointer transition-all active:scale-95"
                                        title="Bring to Front"
                                    >
                                        <ArrowUpToLine className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                            </div>

                            <div>
                                <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                                    Actions
                                </p>
                                <div className="grid grid-cols-2 gap-1.5">
                                    <button
                                        type="button"
                                        onClick={onDuplicate}
                                        className="h-7 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center gap-1.5 cursor-pointer transition-all active:scale-95"
                                        title="Duplicate (Ctrl+D)"
                                    >
                                        <Copy className="w-3.5 h-3.5" />
                                        <span>Duplicate</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={onToggleLock}
                                        className="h-7 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center gap-1.5 cursor-pointer transition-all active:scale-95"
                                        title="Lock (Ctrl+Shift+L)"
                                    >
                                        <Lock className="w-3.5 h-3.5" />
                                        <span>Lock</span>
                                    </button>
                                    {canGroup && (
                                        <button
                                            type="button"
                                            onClick={onGroup}
                                            className="h-7 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center gap-1.5 cursor-pointer transition-all active:scale-95"
                                            title="Group (Ctrl+G)"
                                        >
                                            <Group className="w-3.5 h-3.5" />
                                            <span>Group</span>
                                        </button>
                                    )}
                                    {canUngroup && (
                                        <button
                                            type="button"
                                            onClick={onUngroup}
                                            className="h-7 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center gap-1.5 cursor-pointer transition-all active:scale-95"
                                            title="Ungroup (Ctrl+Shift+G)"
                                        >
                                            <Ungroup className="w-3.5 h-3.5" />
                                            <span>Ungroup</span>
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={onDelete}
                                        className={`h-7 rounded-lg bg-red-950/40 border border-red-900/50 text-red-400 hover:bg-red-900/50 flex items-center justify-center gap-1.5 cursor-pointer transition-all active:scale-95 ${
                                            !canGroup && !canUngroup ? "col-span-2" : ""
                                        }`}
                                        title="Delete (Del)"
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        <span>Delete</span>
                                    </button>
                                </div>
                            </div>
                        </>
                    )}
                </>
            )}
        </div>
    );

    return (
        <>
            {/* Compact Vertical Mini Rail (< lg screens) */}
            <div className="lg:hidden absolute left-3 top-1/2 -translate-y-1/2 z-50 flex items-start gap-2">
                <div className="flex flex-col items-center gap-2 p-1.5 rounded-xl bg-neutral-900/95 backdrop-blur-md border border-neutral-800 shadow-xl">
                    {!allLocked && (
                        <>
                            <button
                                type="button"
                                onClick={() => setCompactExpanded((prev) => !prev)}
                                style={{ backgroundColor: currentStroke }}
                                className="h-7 w-7 rounded-lg border border-neutral-700 transition-transform hover:scale-105 active:scale-95 cursor-pointer"
                                title="Stroke color"
                            />
                            {supportsFill && (
                                <button
                                    type="button"
                                    onClick={() => setCompactExpanded((prev) => !prev)}
                                    style={
                                        currentFill === "transparent"
                                            ? {
                                                  backgroundImage:
                                                      "linear-gradient(45deg, #2a2a2a 25%, transparent 25%), linear-gradient(-45deg, #2a2a2a 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #2a2a2a 75%), linear-gradient(-45deg, transparent 75%, #2a2a2a 75%)",
                                                  backgroundSize: "8px 8px",
                                                  backgroundPosition: "0 0, 0 4px, 4px -4px, -4px 0px",
                                              }
                                            : {
                                                  backgroundColor: currentFill,
                                                  opacity: currentFillStyle === "translucent" ? 0.55 : 1,
                                              }
                                    }
                                    className="h-7 w-7 rounded-lg border border-neutral-700 transition-transform hover:scale-105 active:scale-95 cursor-pointer"
                                    title="Background fill"
                                />
                            )}
                            <Separator className="bg-neutral-800 w-5" />
                            <button
                                type="button"
                                onClick={() => setCompactExpanded((prev) => !prev)}
                                className={`h-7 w-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                                    compactExpanded
                                        ? "bg-blue-600/25 text-blue-300"
                                        : "text-neutral-300 hover:bg-neutral-800"
                                }`}
                                title={compactExpanded ? "Close properties" : "More properties"}
                            >
                                {compactExpanded ? (
                                    <X className="w-4 h-4" />
                                ) : (
                                    <SlidersHorizontal className="w-4 h-4" />
                                )}
                            </button>
                        </>
                    )}

                    {hasSelection && (
                        <>
                            <button
                                type="button"
                                onClick={onToggleLock}
                                className={`h-7 w-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer active:scale-95 ${
                                    allLocked
                                        ? "bg-amber-500/20 text-amber-300 hover:bg-amber-500/30"
                                        : "text-neutral-300 hover:bg-neutral-800"
                                }`}
                                title={allLocked ? "Unlock (Ctrl+Shift+L)" : "Lock (Ctrl+Shift+L)"}
                            >
                                {allLocked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                            </button>
                            {canGroup && (
                                <button
                                    type="button"
                                    onClick={onGroup}
                                    className="h-7 w-7 rounded-lg text-neutral-300 hover:bg-neutral-800 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
                                    title="Group (Ctrl+G)"
                                >
                                    <Group className="w-3.5 h-3.5" />
                                </button>
                            )}
                            {canUngroup && (
                                <button
                                    type="button"
                                    onClick={onUngroup}
                                    className="h-7 w-7 rounded-lg text-neutral-300 hover:bg-neutral-800 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
                                    title="Ungroup (Ctrl+Shift+G)"
                                >
                                    <Ungroup className="w-3.5 h-3.5" />
                                </button>
                            )}
                            {!allLocked && (
                                <>
                                    <button
                                        type="button"
                                        onClick={onDuplicate}
                                        className="h-7 w-7 rounded-lg text-neutral-300 hover:bg-neutral-800 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
                                        title="Duplicate"
                                    >
                                        <Copy className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={onDelete}
                                        className="h-7 w-7 rounded-lg text-red-400 hover:bg-red-950/60 flex items-center justify-center transition-colors cursor-pointer active:scale-95"
                                        title="Delete"
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                </>
                            )}
                        </>
                    )}
                </div>

                {compactExpanded && !allLocked && (
                    <div className="w-60 max-h-[65dvh] overflow-y-auto bg-neutral-900/95 backdrop-blur-md border border-neutral-800 rounded-2xl p-3.5 shadow-2xl animate-in fade-in-0 zoom-in-95 duration-150">
                        {panelBody}
                    </div>
                )}
            </div>

            {/* Desktop Full Left Sidebar (lg+ screens) */}
            <div className="hidden lg:block absolute left-4 top-1/2 -translate-y-1/2 z-50 w-60 max-h-[82dvh] overflow-y-auto bg-neutral-900/95 backdrop-blur-md border border-neutral-800 rounded-2xl p-4 shadow-2xl">
                {panelBody}
            </div>
        </>
    );
}