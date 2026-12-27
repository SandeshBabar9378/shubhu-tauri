import { NextRequest, NextResponse } from "next/server";
import { query, queryOne, withTransaction, type Queryable } from "@/lib/db";
import { getSessionUserId, isGuestId, rethrowPrerenderSignal } from "@/lib/auth";
import { UserProfile } from "@/lib/types";
import {
  MAX_AVATAR_COLLECTION,
  buildAvatarUrl,
  defaultAvatarUrl,
  normalizeAvatarCollection,
  sanitizeAvatar,
} from "@/lib/avatars";

interface UserRow {
  id: string;
  username: string;
  avatar: string;
  email?: string | null;
  avatar_style?: string | null;
  avatar_seed?: string | null;
  avatar_collection?: unknown;
  avatar_setup_done?: boolean | null;
}

const PROFILE_COLUMNS =
  "id, username, avatar, avatar_style, avatar_seed, avatar_collection, avatar_setup_done";

/** Map a database row to the shape the client uses everywhere. */
function toProfile(row: UserRow): UserProfile {
  return {
    id: row.id,
    username: row.username,
    avatar: row.avatar,
    ...(row.email ? { email: row.email } : {}),
    avatarStyle: row.avatar_style ?? "lorelei",
    avatarSeed: row.avatar_seed ?? undefined,
    avatarCollection: normalizeAvatarCollection(row.avatar_collection),
    avatarSetupDone: row.avatar_setup_done === true,
  };
}

async function loadProfile(runner: Queryable, id: string): Promise<UserProfile | undefined> {
  const row = await runner.queryOne<UserRow>(
    `SELECT ${PROFILE_COLUMNS} FROM users WHERE id = $1`,
    [id],
  );
  return row ? toProfile(row) : undefined;
}

// Returns the signed-in account if there is a session, otherwise the guest
// profile for the device id (created on first use, as before).
export async function GET(req: NextRequest) {
  // Touch request data before the try block (see rethrowPrerenderSignal).
  const requestedId = new URL(req.url).searchParams.get("id");
  try {
    const sessionUser = await getSessionUserId(req);
    if (sessionUser) {
      const row = await queryOne<UserRow>(
        `SELECT u.id, u.username, u.avatar, u.avatar_style, u.avatar_seed,
                u.avatar_collection, u.avatar_setup_done, a.email
           FROM users u JOIN accounts a ON a.user_id = u.id
          WHERE u.id = $1`,
        [sessionUser],
      );
      if (row) return NextResponse.json({ user: toProfile(row) });
    }

    const id = requestedId || "user_" + Math.random().toString(36).substring(2, 9);
    if (!isGuestId(id)) {
      return NextResponse.json({ error: "Invalid id" }, { status: 400 });
    }

    let row = await queryOne<UserRow>(`SELECT ${PROFILE_COLUMNS} FROM users WHERE id = $1`, [id]);
    if (!row) {
      const username = `Listener #${id.slice(-4).toUpperCase()}`;
      const avatar = defaultAvatarUrl(id);
      await query(
        "INSERT INTO users (id, username, avatar) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING",
        [id, username, avatar],
      );
      row = await queryOne<UserRow>(`SELECT ${PROFILE_COLUMNS} FROM users WHERE id = $1`, [id]);
    }

    return NextResponse.json({ user: row ? toProfile(row) : undefined });
  } catch (err) {
    rethrowPrerenderSignal(err);
    console.error("API /user GET error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * Decide which profile a write may touch. A session wins; a guest may only
 * edit their own guest id, never an account's.
 */
async function resolveProfileId(
  req: NextRequest,
  body: Record<string, unknown>,
): Promise<{ id: string } | { error: NextResponse }> {
  const sessionUser = await getSessionUserId(req);
  const id = sessionUser ?? (typeof body.id === "string" ? body.id : "");
  if (!id) {
    return { error: NextResponse.json({ error: "id is required" }, { status: 400 }) };
  }
  if (!sessionUser && !isGuestId(id)) {
    return { error: NextResponse.json({ error: "Invalid id" }, { status: 400 }) };
  }
  return { id };
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const target = await resolveProfileId(req, body);
    if ("error" in target) return target.error;

    const action = typeof body.action === "string" ? body.action : "";
    if (action.startsWith("avatar")) {
      return await handleAvatarAction(target.id, action, body);
    }

    const { username } = body;
    if (!username || typeof username !== "string") {
      return NextResponse.json({ error: "id and username are required" }, { status: 400 });
    }

    const existing = await queryOne<UserRow>(`SELECT ${PROFILE_COLUMNS} FROM users WHERE id = $1`, [
      target.id,
    ]);
    const fallbackAvatar = existing?.avatar || defaultAvatarUrl(target.id);
    const finalAvatar =
      typeof body.avatar === "string" && body.avatar ? body.avatar : fallbackAvatar;

    await query(
      `INSERT INTO users (id, username, avatar, avatar_style) VALUES ($1, $2, $3, 'lorelei')
       ON CONFLICT (id) DO UPDATE SET username = EXCLUDED.username, avatar = EXCLUDED.avatar`,
      [target.id, username.slice(0, 40), finalAvatar],
    );

    const user = await loadProfile({ query, queryOne }, target.id);
    return NextResponse.json({ success: true, user });
  } catch (err) {
    console.error("API /user POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * Avatar collection writes. Every mutation runs under a row lock, so two
 * devices saving at the same time apply one after the other instead of
 * overwriting each other's collection.
 */
async function handleAvatarAction(id: string, action: string, body: Record<string, unknown>) {
  const result = await withTransaction(async (tx) => {
    const row = await tx.queryOne<UserRow>(
      `SELECT ${PROFILE_COLUMNS} FROM users WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!row) return { status: 404, error: "Profile not found" };

    const collection = normalizeAvatarCollection(row.avatar_collection);
    let avatar = row.avatar;
    let avatarSeed = row.avatar_seed ?? null;
    let setupDone = row.avatar_setup_done === true;

    if (action === "avatar_add") {
      const incoming = sanitizeAvatar(body.avatar);
      if (!incoming) return { status: 400, error: "That avatar is not valid." };
      if (collection.length >= MAX_AVATAR_COLLECTION) {
        return {
          status: 409,
          error: "Your collection is full. Remove an avatar first.",
          code: "collection_full",
        };
      }
      if (collection.some((item) => item.seed === incoming.seed)) {
        return {
          status: 409,
          error: "This avatar is already in your collection.",
          code: "duplicate_avatar",
        };
      }
      collection.push(incoming);
      // The first saved avatar becomes active when nothing is selected yet.
      if (!avatarSeed) {
        avatarSeed = incoming.seed;
        avatar = buildAvatarUrl(incoming);
      }
    } else if (action === "avatar_remove") {
      const avatarId = typeof body.avatarId === "string" ? body.avatarId : "";
      const index = collection.findIndex((item) => item.id === avatarId);
      if (index === -1) return { status: 404, error: "Avatar not found" };
      const [removed] = collection.splice(index, 1);
      if (avatarSeed === removed.seed || avatar === buildAvatarUrl(removed)) {
        const next = collection[0];
        avatarSeed = next ? next.seed : null;
        avatar = next ? buildAvatarUrl(next) : defaultAvatarUrl(id);
      }
    } else if (action === "avatar_select") {
      const avatarId = typeof body.avatarId === "string" ? body.avatarId : "";
      const chosen = collection.find((item) => item.id === avatarId);
      if (!chosen) return { status: 404, error: "Avatar not found" };
      avatarSeed = chosen.seed;
      avatar = buildAvatarUrl(chosen);
    } else if (action === "avatar_setup_done") {
      setupDone = true;
    } else {
      return { status: 400, error: "Invalid avatar action" };
    }

    await tx.query(
      `UPDATE users
          SET avatar = $2, avatar_seed = $3, avatar_collection = $4::jsonb,
              avatar_style = 'lorelei', avatar_setup_done = $5
        WHERE id = $1`,
      [id, avatar, avatarSeed, JSON.stringify(collection), setupDone],
    );

    const saved = await loadProfile(tx, id);
    return { status: 200, user: saved };
  });

  if ("error" in result) {
    return NextResponse.json(
      { error: result.error, code: "code" in result ? result.code : undefined },
      { status: result.status },
    );
  }
  return NextResponse.json({ user: result.user });
}
