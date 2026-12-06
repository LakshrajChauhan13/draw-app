# Draw App

Draw App is a collaborative canvas for explaining ideas visually. Create a room, invite others, and sketch together while the conversation is happening. It is designed to grow into a space where a presenter or teammate can demonstrate an idea live, others can follow along, and the resulting canvas can be shared as a learning resource.

The project is an early work in progress. The current app provides the foundations for accounts, canvas rooms, drawing, and real-time collaboration. More tools and guided learning features are planned; the roadmap below describes goals, not functionality that is already available.

## What you can do today

- Create an account, sign in, and manage a personal dashboard of canvas rooms.
- Create a canvas room and join an existing room by its ID.
- Draw rectangles, circles, lines, and triangles on a room canvas.
- See drawing updates from other connected participants in real time.
- Load saved drawing data when opening a room.
- Set a room's access mode to private, public view, or public edit.

## Where the project is heading

The goal is to make collaborative drawing useful for teaching, learning, and sharing ideas—not just a shared blank canvas. For example, a teacher could explain a system design by drawing it in a room. Students could watch the work unfold, choose to follow the teacher's view, and later revisit a shared session to review what was taught.

Planned features include:

- More shapes and drawing tools, plus the ability to move shapes and add text.
- Live previews of participants' activity, including cursor movement and in-progress drawing.
- Admin-controlled presentation and following modes, letting participants choose to follow a specific person in the room.
- Shareable canvases or sessions that people elsewhere can view later for learning and reference.
- AI features integrated into the canvas experience to support explaining, exploring, and learning from visual work. The specific AI capabilities are still to be designed.

These plans may change as the project develops. They are not all implemented in the current version.

## Project structure

- `apps/draw-fe` — Next.js frontend for authentication, the dashboard, and drawing rooms.
- `apps/http-server` — Express API for authentication, rooms, access modes, and saved canvas data.
- `apps/ws-server` — WebSocket server for room connections and real-time drawing updates.
- `apps/web` — Separate Next.js app currently using its starter page.
- `packages/db` — Prisma client, PostgreSQL schema, and database migrations.
- `packages/common` — Shared validation schemas and types.
- `packages/backend-common` — Shared backend configuration.
- `packages/ui` — Shared React UI components.
- `packages/eslint-config` and `packages/typescript-config` — Shared lint and TypeScript configuration.

## Getting started

### Requirements

- Node.js 18 or later
- pnpm 9
- A PostgreSQL database

Install dependencies from the repository root:

```bash
pnpm install
```

Create a root `.env` file. Prisma requires `DATABASE_URL` and `DIRECT_URL`; these are not currently included in `.env.example`.

```dotenv
DATABASE_URL=
DIRECT_URL=

JWT_SECRET_KEY=
REFRESH_JWT_SECRET_KEY=

FRONTEND_URL=http://localhost:3002
NEXT_PUBLIC_HTTP_BACKEND_URL=http://localhost:3000
NEXT_PUBLIC_WS_BACKEND_URL=ws://localhost:8080
```

Fill in the database connection strings and use private, securely generated values for both JWT secrets. The app defaults to the local frontend and backend addresses shown above.

Generate the Prisma client and apply the checked-in migrations:

```bash
pnpm --filter @repo/db exec prisma generate
pnpm --filter @repo/db exec prisma migrate deploy
```

Start the workspace development tasks from the root:

```bash
pnpm dev
```

The drawing frontend runs on port `3002`, the HTTP API on port `3000`, and the WebSocket server on port `8080`. Both backend services connect to PostgreSQL on startup.

To run just the drawing frontend:

```bash
pnpm --filter draw-fe dev
```

## Workspace commands

- `pnpm dev` — Run development tasks through Turborepo.
- `pnpm build` — Build configured workspace packages and apps.
- `pnpm lint` — Run configured lint tasks.
- `pnpm check-types` — Run configured TypeScript checks.
- `pnpm format` — Format TypeScript and Markdown files with Prettier.

## Tech stack

The monorepo uses pnpm workspaces and Turborepo. The drawing frontend is built with Next.js, React, and TypeScript. The HTTP API uses Express, the real-time service uses WebSockets, and persisted users, rooms, and drawing messages use PostgreSQL through Prisma.
