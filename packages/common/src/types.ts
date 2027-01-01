import { flattenError, z } from "zod";

export const ROOM_LIMITS = {
    SLUG_MIN: 8,
    SLUG_MAX: 15,
    DESC_MIN: 15,
    DESC_MAX: 100
} as const;

export const SCENE_SCHEMA_VERSION = 1 as const;

export const accessModeSchema = z.enum(
    ["PRIVATE", "PUBLIC_VIEW", "PUBLIC_EDIT"],
    { message: "Invalid or missing access mode selected" }
);

export const roomRoleSchema = z.enum(["ADMIN", "EDITOR", "VIEWER"]);

export const safeSignUpSchema = z.object({
    username: z.string()
        .min(3, "username should be atleast 3 characters")
        .max(25, "username must be under 25 characters")
        .toLowerCase(),
    email: z
        .email('Please provide a valid email address').toLowerCase(),
    password: z.string()
        .min(8, 'Password should be atleast 8 characters')
        .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
        .regex(/[0-9]/, "Password must contain at least one number"),
    photo: z.string().optional()
});

export const safeSignInSchema = z.object({
    email: z.email('Please provide a valid email address').toLowerCase(),
    password: z.string()
        .min(8, 'Password should be atleast 8 characters')
        .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
        .regex(/[0-9]/, "Password must contain at least one number")
});

export const roomSlugSchema = z.object({
    slug: z.string()
        .min(ROOM_LIMITS.SLUG_MIN, `slug should be atleast ${ROOM_LIMITS.SLUG_MIN} characters`)
        .max(ROOM_LIMITS.SLUG_MAX, `slug must be under ${ROOM_LIMITS.SLUG_MAX} characters`),
    description: z.string()
        .min(ROOM_LIMITS.DESC_MIN, `description should be atleast ${ROOM_LIMITS.DESC_MIN} characters`)
        .max(ROOM_LIMITS.DESC_MAX, `description must be under ${ROOM_LIMITS.DESC_MAX} characters`)
});

export const updateAccessModeSchema = z.object({
    accessMode: accessModeSchema
});

// --- VERSIONED SCENE & ELEMENT SCHEMAS ---

const finiteNumber = z.number().finite();

export const strokeStyleSchema = z.enum(["solid", "dashed", "dotted"]);
export const fillStyleSchema = z.enum(["solid", "translucent"]);
export const fontFamilySchema = z.enum(["sans", "hand", "mono"]);
export const textAlignSchema = z.enum(["left", "center", "right"]);

export const pointSchema = z.object({
    x: finiteNumber,
    y: finiteNumber
});

export const viewportSyncSchema = z.object({
    centerX: finiteNumber,
    centerY: finiteNumber,
    scale: finiteNumber.min(0.05).max(10)
});

export const marqueeBoxSchema = z.object({
    minX: finiteNumber,
    maxX: finiteNumber,
    minY: finiteNumber,
    maxY: finiteNumber
});

const baseElementSchema = z.object({
    id: z.string().min(1).max(128),
    // Durability & sync metadata (optional so legacy stored shapes remain valid)
    version: z.number().int().nonnegative().optional(),
    orderKey: z.string().min(1).max(64).optional(),
    isDeleted: z.boolean().optional(),
    // Visual style properties
    strokeColor: z.string().max(64).optional(),
    backgroundColor: z.string().max(64).optional(),
    fillStyle: fillStyleSchema.optional(),
    strokeWidth: finiteNumber.min(0.5).max(32).optional(),
    strokeStyle: strokeStyleSchema.optional(),
    opacity: finiteNumber.min(0).max(1).optional(),
    roundness: finiteNumber.min(0).max(100).optional(),
    // Forward-compatible fields for upcoming editor phases
    angle: finiteNumber.optional(),
    locked: z.boolean().optional(),
    groupIds: z.array(z.string().min(1).max(128)).max(20).optional()
});

export const rectShapeSchema = baseElementSchema.extend({
    type: z.literal("rect"),
    startX: finiteNumber,
    startY: finiteNumber,
    width: finiteNumber,
    height: finiteNumber
});

export const circleShapeSchema = baseElementSchema.extend({
    type: z.literal("circle"),
    startX: finiteNumber,
    startY: finiteNumber,
    endX: finiteNumber,
    endY: finiteNumber
});

export const diamondShapeSchema = baseElementSchema.extend({
    type: z.literal("diamond"),
    startX: finiteNumber,
    startY: finiteNumber,
    endX: finiteNumber,
    endY: finiteNumber
});

export const lineShapeSchema = baseElementSchema.extend({
    type: z.literal("line"),
    startX: finiteNumber,
    startY: finiteNumber,
    endX: finiteNumber,
    endY: finiteNumber
});

export const arrowShapeSchema = baseElementSchema.extend({
    type: z.literal("arrow"),
    startX: finiteNumber,
    startY: finiteNumber,
    endX: finiteNumber,
    endY: finiteNumber
});

export const triangleShapeSchema = baseElementSchema.extend({
    type: z.literal("triangle"),
    startX: finiteNumber,
    startY: finiteNumber,
    endX: finiteNumber,
    endY: finiteNumber
});

export const freedrawShapeSchema = baseElementSchema.extend({
    type: z.literal("freedraw"),
    points: z.array(pointSchema).min(1).max(10000)
});

export const textShapeSchema = baseElementSchema.extend({
    type: z.literal("text"),
    startX: finiteNumber,
    startY: finiteNumber,
    width: finiteNumber,
    height: finiteNumber,
    text: z.string().max(10000),
    fontSize: finiteNumber.min(6).max(300).optional(),
    fontFamily: fontFamilySchema.optional(),
    textAlign: textAlignSchema.optional()
});

export const shapeSchema = z.discriminatedUnion("type", [
    rectShapeSchema,
    circleShapeSchema,
    diamondShapeSchema,
    lineShapeSchema,
    arrowShapeSchema,
    triangleShapeSchema,
    freedrawShapeSchema,
    textShapeSchema
]);

export const sceneDocumentSchema = z.object({
    type: z.literal("draw-app"),
    version: z.literal(SCENE_SCHEMA_VERSION),
    exportedAt: z.string().optional(),
    revision: z.number().int().nonnegative().optional(),
    shapes: z.array(shapeSchema).max(5000)
});

//  SHARED WEBSOCKET PROTOCOL SCHEMAS 

export const wsClientMessageSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("join"),
        payload: z.object({
            roomId: z.string().min(1).max(128),
            lastKnownRevision: z.number().int().nonnegative().optional()
        })
    }),
    z.object({
        type: z.literal("draw"),
        opId: z.string().min(1).max(128).optional(),
        payload: z.object({
            shape: shapeSchema
        })
    }),
    z.object({
        type: z.literal("update-shape"),
        opId: z.string().min(1).max(128).optional(),
        payload: z.object({
            shape: shapeSchema
        })
    }),
    z.object({
        type: z.literal("shape-moving"),
        payload: z.object({
            shape: shapeSchema
        })
    }),
    z.object({
        type: z.literal("shapes-moving"),
        payload: z.object({
            shapes: z.array(shapeSchema).min(1).max(500)
        })
    }),
    z.object({
        type: z.literal("update-shapes"),
        opId: z.string().min(1).max(128).optional(),
        payload: z.object({
            shapes: z.array(shapeSchema).min(1).max(500)
        })
    }),
    z.object({
        type: z.literal("delete-shape"),
        opId: z.string().min(1).max(128).optional(),
        payload: z.object({
            shapeId: z.string().min(1).max(128),
            expectedVersion: z.number().int().nonnegative().optional()
        })
    }),
    z.object({
        type: z.literal("reorder-shape"),
        opId: z.string().min(1).max(128).optional(),
        payload: z.object({
            shapeId: z.string().min(1).max(128),
            orderKey: z.string().min(1).max(64),
            expectedVersion: z.number().int().nonnegative().optional()
        })
    }),
    z.object({
        type: z.literal("clear-canvas"),
        opId: z.string().min(1).max(128).optional()
    }),
    z.object({
        type: z.literal("draw-preview"),
        payload: z.object({
            previewShape: shapeSchema
        })
    }),
    z.object({
        type: z.literal("clear-preview")
    }),
    z.object({
        type: z.literal("cursor-move"),
        payload: z.object({
            x: finiteNumber,
            y: finiteNumber,
            viewport: viewportSyncSchema.optional()
        })
    }),
    z.object({
        type: z.literal("presence-update"),
        payload: z.object({
            selectedIds: z.array(z.string().max(128)).max(500).optional(),
            marqueeBox: marqueeBoxSchema.nullable().optional(),
            eraserPoint: pointSchema.nullable().optional(),
            viewport: viewportSyncSchema.optional()
        })
    }),
    z.object({
        type: z.literal("access-mode-update"),
        payload: z.object({
            accessMode: accessModeSchema
        })
    }),
    z.object({
        type: z.literal("sync-request"),
        payload: z.object({
            roomId: z.string().min(1).max(128),
            sinceRevision: z.number().int().nonnegative()
        })
    })
]);

export const wsServerMessageSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("ack"),
        payload: z.object({
            opId: z.string(),
            roomRevision: z.number().int().nonnegative(),
            shapeId: z.string().optional(),
            version: z.number().int().nonnegative().optional()
        })
    }),
    z.object({
        type: z.literal("sync-state"),
        payload: z.object({
            roomId: z.string(),
            roomRevision: z.number().int().nonnegative(),
            shapes: z.array(shapeSchema)
        })
    }),
    z.object({
        type: z.literal("received"),
        payload: z.object({
            drawing: shapeSchema,
            roomRevision: z.number().int().nonnegative().optional()
        })
    }),
    z.object({
        type: z.literal("shape-updated"),
        payload: z.object({
            shape: shapeSchema,
            roomRevision: z.number().int().nonnegative().optional()
        })
    }),
    z.object({
        type: z.literal("shapes-updated"),
        payload: z.object({
            shapes: z.array(shapeSchema),
            roomRevision: z.number().int().nonnegative().optional()
        })
    }),
    z.object({
        type: z.literal("shape-deleted"),
        payload: z.object({
            shapeId: z.string(),
            roomRevision: z.number().int().nonnegative().optional()
        })
    }),
    z.object({
        type: z.literal("shape-reordered"),
        payload: z.object({
            shapeId: z.string(),
            orderKey: z.string(),
            version: z.number().int().nonnegative().optional(),
            roomRevision: z.number().int().nonnegative().optional()
        })
    }),
    z.object({
        type: z.literal("canvas-cleared"),
        payload: z.object({
            roomRevision: z.number().int().nonnegative().optional()
        }).optional()
    }),
    z.object({
        type: z.literal("live-preview-update"),
        payload: z.object({
            userId: z.string().optional(),
            previewShape: shapeSchema
        })
    }),
    z.object({
        type: z.literal("clear-live-preview"),
        payload: z.object({
            userId: z.string().optional()
        }).optional()
    }),
    z.object({
        type: z.literal("cursor-update"),
        payload: z.object({
            userId: z.string(),
            username: z.string(),
            x: finiteNumber,
            y: finiteNumber,
            viewport: viewportSyncSchema.optional()
        })
    }),
    z.object({
        type: z.literal("presence-update"),
        payload: z.object({
            userId: z.string(),
            username: z.string(),
            selectedIds: z.array(z.string()).optional(),
            marqueeBox: marqueeBoxSchema.nullable().optional(),
            eraserPoint: pointSchema.nullable().optional(),
            viewport: viewportSyncSchema.optional()
        })
    }),
    z.object({
        type: z.literal("room-users"),
        payload: z.object({
            users: z.array(z.object({
                userId: z.string(),
                username: z.string()
            }))
        })
    }),
    z.object({
        type: z.literal("cursor-leave"),
        payload: z.object({
            userId: z.string()
        })
    }),
    z.object({
        type: z.literal("access-mode-update"),
        payload: z.object({
            accessMode: accessModeSchema
        })
    }),
    z.object({
        type: z.literal("system"),
        message: z.string()
    }),
    z.object({
        type: z.literal("error"),
        code: z.string().optional(),
        message: z.string()
    })
]);

export const flatten_Error = flattenError;
export { z };

export type AccessModeType = z.infer<typeof accessModeSchema>;
export type RoomRoleType = z.infer<typeof roomRoleSchema>;
export type safeSignUpSchemaType = z.infer<typeof safeSignUpSchema>;
export type SafeSignInSchemaType = z.infer<typeof safeSignInSchema>;
export type RoomSlugSchemaType = z.infer<typeof roomSlugSchema>;
export type updateAccessModeSchemaType = z.infer<typeof updateAccessModeSchema>;

export type StrokeStyle = z.infer<typeof strokeStyleSchema>;
export type FillStyle = z.infer<typeof fillStyleSchema>;
export type Point = z.infer<typeof pointSchema>;
export type Shapes = z.infer<typeof shapeSchema>;
export type SceneDocument = z.infer<typeof sceneDocumentSchema>;
export type WSClientMessage = z.infer<typeof wsClientMessageSchema>;
export type WSServerMessage = z.infer<typeof wsServerMessageSchema>;
export type ViewportSync = z.infer<typeof viewportSyncSchema>;
export type FontFamily = z.infer<typeof fontFamilySchema>;
export type TextAlign = z.infer<typeof textAlignSchema>;

// --- COLLATION-SAFE FRACTIONAL Z-ORDER KEYS (lowercase a-z only) ---
const ORDER_ALPHABET = "abcdefghijklmnopqrstuvwxyz";
const ORDER_BASE = ORDER_ALPHABET.length;

export function generateOrderKeyBetween(prev: string | null, next: string | null): string {
    if (prev && next && prev >= next) {
        return generateOrderKeyBetween(prev, null);
    }

    const a = prev ?? "";
    const b = next ?? "";
    let result = "";
    let i = 0;

    while (true) {
        const aCode = i < a.length ? ORDER_ALPHABET.indexOf(a[i]!) : 0;
        const bCode = i < b.length ? ORDER_ALPHABET.indexOf(b[i]!) : ORDER_BASE;

        if (aCode === bCode) {
            result += ORDER_ALPHABET[aCode]!;
            i++;
            continue;
        }

        if (bCode - aCode > 1) {
            const mid = Math.floor((aCode + bCode) / 2);
            result += ORDER_ALPHABET[mid]!;
            return result;
        }

        result += ORDER_ALPHABET[aCode]!;
        i++;
        while (true) {
            const nextACode = i < a.length ? ORDER_ALPHABET.indexOf(a[i]!) : 0;
            if (ORDER_BASE - nextACode > 1) {
                const mid = Math.floor((nextACode + ORDER_BASE) / 2);
                result += ORDER_ALPHABET[mid]!;
                return result;
            }
            result += ORDER_ALPHABET[nextACode]!;
            i++;
        }
    }
}