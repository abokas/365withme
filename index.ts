import { createClient } from "npm:@supabase/supabase-js@2";

const BOT = Deno.env.get("BOT_TOKEN")!;
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const J = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const enc = new TextEncoder();

async function hmac(key: Uint8Array, msg: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}
const hex = (u: Uint8Array) => [...u].map((b) => b.toString(16).padStart(2, "0")).join("");

// Проверка подписи Telegram Mini App (initData)
async function verify(initData: string) {
  const p = new URLSearchParams(initData);
  const hash = p.get("hash");
  if (!hash) return null;
  p.delete("hash");
  const str = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const secret = await hmac(enc.encode("WebAppData"), BOT);
  if (hex(await hmac(secret, str)) !== hash) return null;
  if (Date.now() / 1000 - Number(p.get("auth_date")) > 86400) return null;
  const u = JSON.parse(p.get("user") || "null");
  if (!u) return null;
  return { id: u.id as number, name: (u.first_name || "") as string, start: p.get("start_param") || "" };
}

async function state(pid: string, uid: number) {
  const [pr, mem, pl, ev] = await Promise.all([
    sb.from("pairs").select("code").eq("id", pid).single(),
    sb.from("members").select("*", { count: "exact", head: true }).eq("pair_id", pid),
    sb.from("plans").select("id,title,date,time,done,by_tg").eq("pair_id", pid)
      .order("date").order("time").limit(500),
    sb.from("events").select("kind,by_tg,ts").eq("pair_id", pid).maybeSingle(),
  ]);
  return {
    me: uid,
    code: pr.data?.code,
    partners: mem.count ?? 1,
    plans: pl.data ?? [],
    event: ev.data ? { kind: ev.data.kind, by: ev.data.by_tg, ts: ev.data.ts } : null,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { initData, action, ...a } = await req.json();
    const u = await verify(String(initData || ""));
    if (!u) return J({ error: "Не удалось проверить Telegram-вход" }, 401);

    // Находим пару пользователя, либо вступаем по коду из ссылки, либо создаём новую
    const { data: m } = await sb.from("members").select("pair_id").eq("tg_id", u.id).maybeSingle();
    let pid: string | null = m?.pair_id ?? null;
    if (!pid) {
      if (u.start) {
        const { data: pr } = await sb.from("pairs").select("id").eq("code", u.start).maybeSingle();
        if (pr) {
          const { count } = await sb.from("members").select("*", { count: "exact", head: true }).eq("pair_id", pr.id);
          if ((count ?? 0) < 2) pid = pr.id;
        }
      }
      if (!pid) {
        const code = crypto.randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase();
        const { data: np, error } = await sb.from("pairs").insert({ code }).select("id").single();
        if (error) throw error;
        pid = np.id;
      }
      await sb.from("members").insert({ tg_id: u.id, pair_id: pid, name: u.name });
    }

    if (action === "join") {
      const code = String(a.code || "").trim().toUpperCase();
      const { data: pr } = await sb.from("pairs").select("id").eq("code", code).maybeSingle();
      if (!pr) return J({ error: "Код не найден" }, 400);
      if (pr.id !== pid) {
        const { count } = await sb.from("members").select("*", { count: "exact", head: true }).eq("pair_id", pr.id);
        if ((count ?? 0) >= 2) return J({ error: "В этой паре уже двое" }, 400);
        await sb.from("members").update({ pair_id: pr.id }).eq("tg_id", u.id);
        const { count: left } = await sb.from("members").select("*", { count: "exact", head: true }).eq("pair_id", pid);
        if (!left) await sb.from("pairs").delete().eq("id", pid);
        pid = pr.id;
      }
    } else if (action === "add") {
      const title = String(a.title || "").trim().slice(0, 80);
      const date = String(a.date || "");
      const time = /^\d{2}:\d{2}$/.test(String(a.time || "")) ? String(a.time) : "";
      if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return J({ error: "Неверные данные" }, 400);
      await sb.from("plans").insert({ pair_id: pid, title, date, time, by_tg: u.id });
    } else if (action === "toggle") {
      await sb.from("plans").update({ done: !!a.done }).eq("id", String(a.id)).eq("pair_id", pid);
    } else if (action === "del") {
      await sb.from("plans").delete().eq("id", String(a.id)).eq("pair_id", pid);
    } else if (action === "bear") {
      if (["hug", "love", "poke"].includes(a.kind)) {
        await sb.from("events").upsert({ pair_id: pid, kind: a.kind, by_tg: u.id, ts: Date.now() });
      }
    }
    return J(await state(pid!, u.id));
  } catch (e) {
    console.error(e);
    return J({ error: "Ошибка сервера" }, 500);
  }
});
