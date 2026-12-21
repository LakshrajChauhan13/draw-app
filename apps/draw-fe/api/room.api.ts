import { AccessMode } from "@/app/component/RoomCanvas";
import { axiosTnstance } from "@/utils/axiosInstance";
import { shapeSchema, Shapes } from "@repo/common/types";

export async function userSignUpApi(username: string, email: string, password: string){
    const response = await axiosTnstance.post('/signup', {
        username: username, 
        email: email,
        password: password
    });
    return response.data;
}

export async function userSignInApi( email: string, password: string ){
    const response = await axiosTnstance.post('/signin', {
        email: email,
        password: password
    });
    return response.data;
}

export async function userSignOutApi(){
    const response = await axiosTnstance.post('/signout')
    return response.data
}

export async function createRoomApi(slug: string, description: string){
    // const token = localStorage.getItem('token')
    const response = await axiosTnstance.post('/room', {
        slug: slug,
        description: description
    });
    return response.data;
}

export async function deleteRoomApi(id: string) {
    // const token = localStorage.getItem('token');
    const response = await axiosTnstance.delete(`/room/${id}`)
    return response.data;
}

export async function getExistingShapes(roomId: string, cookieHeader?: string){
    const response = await axiosTnstance.get(`/room/chats/${roomId}`, {
        headers: cookieHeader ? { Cookie: cookieHeader } : undefined,
    });

    const { elements, messages, accessMode, admin, roomRevision } = response.data;

    const rawShapes: unknown[] =
        Array.isArray(elements) && elements.length > 0
            ? elements
            : (messages ?? []).map((x: { message: string }) => JSON.parse(x.message));

    const shapes: Shapes[] = [];
    for (const item of rawShapes) {
        const parsed = shapeSchema.safeParse(item);
        if (parsed.success) {
            shapes.push(parsed.data);
        }
    }

    return {
        shapes,
        accessMode,
        admin,
        roomRevision: typeof roomRevision === "number" ? roomRevision : 0,
    };
}

export async function getAllRoomsApi() {
    const token = localStorage.getItem('token')
    const response = await axiosTnstance.get('/all/rooms')

    return response.data;
}

export async function isRoomExistsApi(roomId: string, cookieHeader?: string){
    try{
        const response = await axiosTnstance.get(`/check/${roomId}/`, {
            headers: cookieHeader ? { Cookie: cookieHeader } : undefined
        })
        console.log(response.data)
        return response.data
    }catch(error: unknown){
        console.error("API Error in isRoomExistsApi:", error);
        throw error
    }
}

export async function toggleAccessModeApi(roomId: string, accessMode: AccessMode) {
    const response = await axiosTnstance.patch(`/room/${roomId}/access`, {
        accessMode: accessMode
    })

    return response.data;
}