"use client";

import { FillStyle, ShapeStyle, Shapes, StrokeStyle } from "@/draw";
import { Separator } from "@/components/ui/separator";
import {
    ArrowDown,
    ArrowDownToLine,
    ArrowUp,
    ArrowUpToLine,
    Copy,
    SlidersHorizontal,
    Trash2,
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

// Opaque base colors — rendered solid or translucent depending on fillStyle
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

interface PropertiesPanelProps {
    activeStyle: ShapeStyle;
    selectedShapes: Shapes[];
    showPanel: boolean;
    onStyleChange: (patch: Partial<ShapeStyle>) => void;
    onBringToFront: () => void;
    onBringForward: () => void;
    onSendBackward: () => void;
    onSendToBack: () => void;
    onDuplicate: () => void;
    onDelete: () => void;
}

export function PropertiesPanel({
    activeStyle,
    selectedShapes,
    showPanel,
    onStyleChange,
    onBringToFront,
    onBringForward,
    onSendBackward,
    onSendToBack,
    onDuplicate,
    onDelete,
}: PropertiesPanelProps) {
    const [mobileOpen, setMobileOpen] = useState(false);

    if (!showPanel) return null;

    const target = selectedShapes[0];
    const currentStroke = target?.strokeColor ?? activeStyle.strokeColor;
    const currentFill = target?.backgroundColor ?? activeStyle.backgroundColor;
    const currentFillStyle = target?.fillStyle ?? activeStyle.fillStyle;
    const currentWidth = target?.strokeWidth ?? activeStyle.strokeWidth;
    const currentStrokeStyle = target?.strokeStyle ?? activeStyle.strokeStyle;
    const currentOpacity = target?.opacity ?? activeStyle.opacity;
    const currentRoundness = target?.roundness ?? activeStyle.roundness;

    const hasSelection = selectedShapes.length > 0;
    const supportsFill =
        !hasSelection ||
        selectedShapes.some((s) =>
            ["rect", "circle", "diamond", "triangle"].includes(s.type)
        );
    const supportsRoundness =
        !hasSelection || selectedShapes.some((s) => s.type === "rect");

    const panelBody = (
        <div className="flex flex-col gap-4 text-xs text-neutral-200">
            {/* Stroke Color */}
            <div>
                <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-2 font-medium">
                    Stroke
                </p>
                <div className="flex items-center gap-1.5 flex-wrap">
                    {STROKE_COLORS.map((color) => (
                        <button
                            key={color}
                            type="button"
                            onClick={() => onStyleChange({ strokeColor: color })}
                            style={{ backgroundColor: color }}
                            className={`h-6 w-6 rounded-md border transition-all cursor-pointer ${
                                currentStroke === color
                                    ? "ring-2 ring-blue-500 ring-offset-2 ring-offset-neutral-900 scale-105 border-white"
                                    : "border-neutral-700 hover:scale-105"
                            }`}
                            title={color}
                        />
                    ))}
                    {/* Custom Stroke Picker */}
                    <label
                        className="h-6 w-6 rounded-md border border-neutral-700 overflow-hidden cursor-pointer hover:scale-105 transition-transform ml-auto"
                        title="Custom stroke color"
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

            {/* Background Fill & Solid/Translucent Toggle */}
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
                                className={`h-6 w-6 rounded-md border transition-all cursor-pointer ${
                                    currentFill === color
                                        ? "ring-2 ring-blue-500 ring-offset-2 ring-offset-neutral-900 scale-105 border-white"
                                        : "border-neutral-700 hover:scale-105"
                                }`}
                                title={color === "transparent" ? "Transparent" : color}
                            />
                        ))}
                        {/* Custom Fill Picker */}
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

                    {/* Solid vs Translucent Fill Mode */}
                    {currentFill !== "transparent" && (
                        <div>
                            <p className="text-[11px] uppercase tracking-wider text-neutral-400 mb-1.5 font-medium">
                                Fill Style
                            </p>
                            <div className="grid grid-cols-2 gap-1.5">
                                {FILL_STYLES.map((fs) => (
                                    <button
                                        key={fs.value}
                                        type="button"
                                        onClick={() => onStyleChange({ fillStyle: fs.value })}
                                        className={`h-8 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                                            currentFillStyle === fs.value
                                                ? "bg-blue-600/25 border-blue-500 text-blue-300"
                                                : "bg-neutral-800/70 border-neutral-800 hover:bg-neutral-800 text-neutral-300"
                                        }`}
                                    >
                                        {fs.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}

            <Separator className="bg-neutral-800" />

            {/* Stroke Width */}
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
                            className={`h-8 rounded-lg border flex items-center justify-center transition-colors cursor-pointer ${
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

            {/* Stroke Style */}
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
                            className={`h-8 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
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
                                className={`h-8 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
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
                                className="h-8 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center cursor-pointer transition-colors"
                                title="Send to Back"
                            >
                                <ArrowDownToLine className="w-4 h-4" />
                            </button>
                            <button
                                type="button"
                                onClick={onSendBackward}
                                className="h-8 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center cursor-pointer transition-colors"
                                title="Send Backward"
                            >
                                <ArrowDown className="w-4 h-4" />
                            </button>
                            <button
                                type="button"
                                onClick={onBringForward}
                                className="h-8 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center cursor-pointer transition-colors"
                                title="Bring Forward"
                            >
                                <ArrowUp className="w-4 h-4" />
                            </button>
                            <button
                                type="button"
                                onClick={onBringToFront}
                                className="h-8 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center cursor-pointer transition-colors"
                                title="Bring to Front"
                            >
                                <ArrowUpToLine className="w-4 h-4" />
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
                                className="h-8 rounded-lg bg-neutral-800/70 border border-neutral-800 hover:bg-neutral-800 flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                                title="Duplicate (Ctrl+D)"
                            >
                                <Copy className="w-3.5 h-3.5" />
                                <span>Duplicate</span>
                            </button>
                            <button
                                type="button"
                                onClick={onDelete}
                                className="h-8 rounded-lg bg-red-950/40 border border-red-900/50 text-red-400 hover:bg-red-900/50 flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                                title="Delete (Del)"
                            >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Delete</span>
                            </button>
                        </div>
                    </div>
                </>
            )}
        </div>
    );

    return (
        <>
            {/* Mobile Toggle Button */}
            <button
                type="button"
                onClick={() => setMobileOpen((prev) => !prev)}
                className="md:hidden absolute top-14 left-3 z-50 p-2.5 rounded-xl bg-neutral-900/95 backdrop-blur-md border border-neutral-800 text-neutral-200 shadow-lg cursor-pointer"
                title="Properties"
            >
                {mobileOpen ? (
                    <X className="w-4 h-4" />
                ) : (
                    <SlidersHorizontal className="w-4 h-4" />
                )}
            </button>

            {/* Mobile Floating Drawer */}
            {mobileOpen && (
                <div className="md:hidden absolute top-26 left-3 z-50 w-72 max-h-[60dvh] overflow-y-auto bg-neutral-900/95 backdrop-blur-md border border-neutral-800 rounded-2xl p-4 shadow-2xl">
                    {panelBody}
                </div>
            )}

            {/* Desktop Persistent Left Sidebar (Excalidraw-sized) */}
            <div className="hidden md:block absolute left-4 top-1/2 -translate-y-1/2 z-50 w-64 max-h-[82dvh] overflow-y-auto bg-neutral-900/95 backdrop-blur-md border border-neutral-800 rounded-2xl p-4 shadow-2xl">
                {panelBody}
            </div>
        </>
    );
}