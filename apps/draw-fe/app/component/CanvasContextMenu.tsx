"use client";

import { ContextMenuRequest } from "@/draw";
import { Separator } from "@/components/ui/separator";
import {
    ArrowDown,
    ArrowDownToLine,
    ArrowUp,
    ArrowUpToLine,
    CheckSquare,
    Clipboard,
    Copy,
    FileJson,
    Grid3X3,
    Group,
    Image as ImageIcon,
    Lock,
    Moon,
    RotateCcw,
    Sun,
    Trash2,
    Ungroup,
    Unlock,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface CanvasContextMenuProps {
    menu: ContextMenuRequest | null;
    isReadOnly: boolean;
    hasSelection: boolean;
    hasClipboard: boolean;
    canGroup: boolean;
    canUngroup: boolean;
    allLocked: boolean;
    showGrid: boolean;
    theme: "dark" | "light";
    onClose: () => void;
    onCopy: () => void;
    onPasteHere: (worldX: number, worldY: number) => void;
    onDuplicate: () => void;
    onGroup: () => void;
    onUngroup: () => void;
    onToggleLock: () => void;
    onBringToFront: () => void;
    onBringForward: () => void;
    onSendBackward: () => void;
    onSendToBack: () => void;
    onDelete: () => void;
    onSelectAll: () => void;
    onToggleGrid: () => void;
    onToggleTheme: () => void;
    onResetZoom: () => void;
    onExportPNG: () => void;
    onExportJSON: () => void;
}

function MenuItem({
    icon,
    label,
    shortcut,
    destructive = false,
    disabled = false,
    onClick,
}: {
    icon: React.ReactNode;
    label: string;
    shortcut?: string;
    destructive?: boolean;
    disabled?: boolean;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onClick}
            className={`w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                disabled
                    ? "opacity-40 cursor-not-allowed"
                    : destructive
                      ? "text-red-400 hover:bg-red-500/15 hover:text-red-300 cursor-pointer"
                      : "text-neutral-200 hover:bg-neutral-800 cursor-pointer"
            }`}
        >
            <span className="flex items-center gap-2.5">
                <span className="w-3.5 h-3.5 flex items-center justify-center opacity-80">
                    {icon}
                </span>
                <span>{label}</span>
            </span>
            {shortcut && (
                <span className="text-[10px] font-mono text-neutral-500 shrink-0">{shortcut}</span>
            )}
        </button>
    );
}

export function CanvasContextMenu({
    menu,
    isReadOnly,
    hasSelection,
    hasClipboard,
    canGroup,
    canUngroup,
    allLocked,
    showGrid,
    theme,
    onClose,
    onCopy,
    onPasteHere,
    onDuplicate,
    onGroup,
    onUngroup,
    onToggleLock,
    onBringToFront,
    onBringForward,
    onSendBackward,
    onSendToBack,
    onDelete,
    onSelectAll,
    onToggleGrid,
    onToggleTheme,
    onResetZoom,
    onExportPNG,
    onExportJSON,
}: CanvasContextMenuProps) {
    const menuRef = useRef<HTMLDivElement | null>(null);
    const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

    // Clamp menu position inside the viewport so it never clips off mobile or laptop edges
    useLayoutEffect(() => {
        if (!menu || !menuRef.current) return;
        const rect = menuRef.current.getBoundingClientRect();
        const pad = 10;
        const left = Math.min(menu.screenX, window.innerWidth - rect.width - pad);
        const top = Math.min(menu.screenY, window.innerHeight - rect.height - pad);
        setPos({ left: Math.max(pad, left), top: Math.max(pad, top) });
    }, [menu]);

    useEffect(() => {
        if (!menu) return;
        const handleKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        window.addEventListener("keydown", handleKey);
        return () => window.removeEventListener("keydown", handleKey);
    }, [menu, onClose]);

    if (!menu) return null;

    const run = (fn: () => void) => {
        fn();
        onClose();
    };

    return (
        <div
            ref={menuRef}
            onContextMenu={(e) => e.preventDefault()}
            onPointerDown={(e) => e.stopPropagation()}
            style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
            className="fixed z-[100] w-56 max-h-[80dvh] overflow-y-auto rounded-xl bg-neutral-900/95 backdrop-blur-md border border-neutral-800 p-1.5 shadow-2xl animate-in fade-in-0 zoom-in-95 duration-100"
        >
            {!isReadOnly && hasSelection ? (
                <div className="flex flex-col gap-0.5">
                    <MenuItem
                        icon={<Copy className="w-3.5 h-3.5" />}
                        label="Copy"
                        shortcut="Ctrl+C"
                        onClick={() => run(onCopy)}
                    />
                    <MenuItem
                        icon={<Clipboard className="w-3.5 h-3.5" />}
                        label="Paste here"
                        shortcut="Ctrl+V"
                        disabled={!hasClipboard}
                        onClick={() => run(() => onPasteHere(menu.worldX, menu.worldY))}
                    />
                    <MenuItem
                        icon={<Copy className="w-3.5 h-3.5" />}
                        label="Duplicate"
                        shortcut="Ctrl+D"
                        onClick={() => run(onDuplicate)}
                    />

                    <Separator className="my-1 bg-neutral-800" />

                    {canGroup && (
                        <MenuItem
                            icon={<Group className="w-3.5 h-3.5" />}
                            label="Group selection"
                            shortcut="Ctrl+G"
                            onClick={() => run(onGroup)}
                        />
                    )}
                    {canUngroup && (
                        <MenuItem
                            icon={<Ungroup className="w-3.5 h-3.5" />}
                            label="Ungroup"
                            shortcut="Ctrl+Shift+G"
                            onClick={() => run(onUngroup)}
                        />
                    )}
                    <MenuItem
                        icon={
                            allLocked ? (
                                <Unlock className="w-3.5 h-3.5" />
                            ) : (
                                <Lock className="w-3.5 h-3.5" />
                            )
                        }
                        label={allLocked ? "Unlock" : "Lock"}
                        shortcut="Ctrl+Shift+L"
                        onClick={() => run(onToggleLock)}
                    />

                    <Separator className="my-1 bg-neutral-800" />

                    <MenuItem
                        icon={<ArrowUpToLine className="w-3.5 h-3.5" />}
                        label="Bring to front"
                        disabled={allLocked}
                        onClick={() => run(onBringToFront)}
                    />
                    <MenuItem
                        icon={<ArrowUp className="w-3.5 h-3.5" />}
                        label="Bring forward"
                        disabled={allLocked}
                        onClick={() => run(onBringForward)}
                    />
                    <MenuItem
                        icon={<ArrowDown className="w-3.5 h-3.5" />}
                        label="Send backward"
                        disabled={allLocked}
                        onClick={() => run(onSendBackward)}
                    />
                    <MenuItem
                        icon={<ArrowDownToLine className="w-3.5 h-3.5" />}
                        label="Send to back"
                        disabled={allLocked}
                        onClick={() => run(onSendToBack)}
                    />

                    <Separator className="my-1 bg-neutral-800" />

                    <MenuItem
                        icon={<Trash2 className="w-3.5 h-3.5" />}
                        label="Delete"
                        shortcut="Del"
                        destructive
                        disabled={allLocked}
                        onClick={() => run(onDelete)}
                    />
                </div>
            ) : (
                <div className="flex flex-col gap-0.5">
                    {!isReadOnly && (
                        <>
                            <MenuItem
                                icon={<Clipboard className="w-3.5 h-3.5" />}
                                label="Paste here"
                                shortcut="Ctrl+V"
                                disabled={!hasClipboard}
                                onClick={() => run(() => onPasteHere(menu.worldX, menu.worldY))}
                            />
                            <MenuItem
                                icon={<CheckSquare className="w-3.5 h-3.5" />}
                                label="Select all"
                                shortcut="Ctrl+A"
                                onClick={() => run(onSelectAll)}
                            />
                            <Separator className="my-1 bg-neutral-800" />
                        </>
                    )}
                    <MenuItem
                        icon={<Grid3X3 className="w-3.5 h-3.5" />}
                        label={showGrid ? "Hide grid" : "Show grid"}
                        onClick={() => run(onToggleGrid)}
                    />
                    <MenuItem
                        icon={
                            theme === "dark" ? (
                                <Sun className="w-3.5 h-3.5" />
                            ) : (
                                <Moon className="w-3.5 h-3.5" />
                            )
                        }
                        label={theme === "dark" ? "Light canvas" : "Dark canvas"}
                        onClick={() => run(onToggleTheme)}
                    />
                    <MenuItem
                        icon={<RotateCcw className="w-3.5 h-3.5" />}
                        label="Reset zoom"
                        shortcut="Ctrl+0"
                        onClick={() => run(onResetZoom)}
                    />
                    <Separator className="my-1 bg-neutral-800" />
                    <MenuItem
                        icon={<ImageIcon className="w-3.5 h-3.5" />}
                        label="Export as PNG"
                        onClick={() => run(onExportPNG)}
                    />
                    <MenuItem
                        icon={<FileJson className="w-3.5 h-3.5" />}
                        label="Save scene (.json)"
                        onClick={() => run(onExportJSON)}
                    />
                </div>
            )}
        </div>
    );
}