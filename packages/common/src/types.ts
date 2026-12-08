import { flattenError, z } from "zod";

export const ROOM_LIMITS = {
    SLUG_MIN: 8,
    SLUG_MAX: 15,
    DESC_MIN: 15,
    DESC_MAX: 100
} as const;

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
})

export const safeSignInSchema = z.object({
    email: z.email('Please provide a valid email address').toLowerCase(),
    password: z.string()
        .min(8, 'Password should be atleast 8 characters')
        .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
        .regex(/[0-9]/, "Password must contain at least one number")
})

export const roomSlugSchema = z.object({
    slug: z.string()
        .min(ROOM_LIMITS.SLUG_MIN, `slug should be atleast ${ROOM_LIMITS.SLUG_MIN} characters`)
        .max(ROOM_LIMITS.SLUG_MAX, `slug must be under ${ROOM_LIMITS.SLUG_MAX} characters`),
    description: z.string()
        .min(ROOM_LIMITS.DESC_MIN, `description should be atleast ${ROOM_LIMITS.DESC_MIN} characters`)
        .max(ROOM_LIMITS.DESC_MAX, `description must be under ${ROOM_LIMITS.DESC_MAX} characters`)
})

export const updateAccessModeSchema = z.object({
    accessMode: z.enum(
        ["PRIVATE", "PUBLIC_VIEW", "PUBLIC_EDIT"], 
        { message: "Invalid or missing access mode selected"}
    )
});

export const flatten_Error = flattenError;
export { z }
export type safeSignUpSchemaType = z.infer<typeof safeSignUpSchema>
export type SafeSignInSchemaType = z.infer<typeof safeSignInSchema>
export type RoomSlugSchemaType = z.infer<typeof roomSlugSchema>
export type updateAccessModeSchemaType = z.infer<typeof updateAccessModeSchema>