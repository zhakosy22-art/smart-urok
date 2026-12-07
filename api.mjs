import { getStore } from "@netlify/blobs";
import { scryptSync, randomBytes, createHash, timingSafeEqual } from "node:crypto";
export const config = { path: "/api/*" };

const S = () => getStore({ name: "smart-urok", consistency: "strong" });   // читаем всегда свежие данные (по умолчанию Netlify отдаёт обновления с задержкой до 60 с)
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
const get = k => S().get(k, { type: "json" }), put = (k, v) => S().setJSON(k, v);
const list = async p => { const { blobs } = await S().list({ prefix: p }); return (await Promise.all(blobs.map(b => get(b.key)))).filter(Boolean); };
const shuf = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const hash = s => { let h = 5381; for (const c of s) h = (h * 33 ^ c.charCodeAt(0)) >>> 0; return h.toString(36); };
const view = (a, t) => a.qs.map(e => ({ q: t.qs[e.i].q, o: e.p.map(j => t.qs[e.i].o[j]) })); // без правильных ответов
const uidOf = e => createHash("sha256").update(e).digest("hex").slice(0, 32);
const pwHash = (p, salt) => scryptSync(p, salt, 32).toString("hex");
const session = async u => { const t = crypto.randomUUID() + crypto.randomUUID(); await put("sessions/" + t, { uid: u.id, exp: Date.now() + 90 * 864e5 }); return t; };
const cleanAns = (x, a) => { const o = {}; a.qs.forEach((e, i) => { const p = x && x[i]; if (Number.isInteger(p) && p >= 0 && p < e.p.length) o[i] = p; }); return o; };
const cleanSw = x => (Array.isArray(x) ? x : []).slice(0, 300).filter(s => s && Number.isFinite(s.t) && ["hidden", "blur", "back"].includes(s.e)).map(s => ({ t: s.t, e: s.e }));
const no = J({ error: "Нужен пароль учителя" }, 401);

export default async req => {
  const [r, id] = new URL(req.url).pathname.replace(/^\/api\//, "").split("/");
  const post = req.method === "POST", b = post ? await req.json().catch(() => ({})) : {};
  const who = async () => { const t = req.headers.get("x-key"), s = t ? await get("sessions/" + t) : null; return s && s.exp > Date.now() ? s.uid : null; };   // сессия читается только в запросах учителя
  const mine = async () => { const a = await get("attempts/" + b.id); return a && a.tok === b.tok ? a : null; };
  try {
    if (r === "ping") return J({ ok: !!(await who()), v: 3 });   // v — версия, клиент сверяет её со своей

    if (r === "register" && post) {                       // регистрация учителя
      const email = String(b.email || "").trim().toLowerCase(), first = String(b.first || "").trim(), last = String(b.last || "").trim(), pw = String(b.password || "");
      if (!/^\S+@\S+\.\S+$/.test(email) || !first || !last) return J({ error: "Заполните имя, фамилию и корректный email" }, 400);
      if (pw.length < 6) return J({ error: "Пароль — минимум 6 символов" }, 400);
      const id = uidOf(email);
      if (await get("users/" + id)) return J({ error: "Этот email уже зарегистрирован. Нажмите «Войти»." }, 409);
      const salt = randomBytes(16).toString("hex"), u = { id, email, first, last, salt, hash: pwHash(pw, salt), created: Date.now() };
      await put("users/" + id, u);
      return J({ token: await session(u), name: first });
    }
    if (r === "login" && post) {                          // вход: email + пароль
      const u = await get("users/" + uidOf(String(b.email || "").trim().toLowerCase()));
      const ok = u && timingSafeEqual(Buffer.from(pwHash(String(b.password || ""), u.salt), "hex"), Buffer.from(u.hash, "hex"));
      if (!ok) return J({ error: "Неверный email или пароль" }, 401);
      return J({ token: await session(u), name: u.first });
    }

    if (r === "generate" && post) {                       // ИИ (Groq): ключ хранится только на сервере
      if (!(await who())) return no;
      const key = (process.env.GROQ_API_KEY || "").trim().replace(/^["']|["']$/g, "");
      if (!key) return J({ error: "На сервере не задана переменная GROQ_API_KEY (Netlify → Site configuration → Environment variables)" }, 500);
      const model = (process.env.GROQ_MODEL || "openai/gpt-oss-120b").trim();
      const target = Math.min(30, Math.max(3, Math.round(Number(b.target)) || 12));
      const mat = String(b.material || ""), mid = Math.ceil(mat.length / 2);
      const part = (b.part === 1 ? mat.slice(0, mid) : b.part === 2 ? mat.slice(mid) : mat).slice(0, 9000);   // каждая половина — отдельный запрос: меньше токенов, быстрее, меньше шанс упереться в лимит Groq
      const prompt = `Ты помощник учителя. Используя ТОЛЬКО приведённый материал урока, составь ${target} тестовых вопросов, в каждом ровно 4 варианта ответа и один верный. Проверяй понимание (причины, применение, порядок шагов, примеры), а не только определения. Смешай уровни сложности: 1 лёгкий, 2 средний, 3 сложный. Не выходи за рамки материала. Верни ТОЛЬКО JSON-объект без пояснений: {"questions":[{"q":"...","options":["...","...","...","..."],"answer":0,"level":1}]}, answer — индекс верного варианта (с нуля).\nТема: ${String(b.topic || "")}\nМатериал:\n${part}`;
      const ask = extra => fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + key },
        body: JSON.stringify({ model, messages: [{ role: "system", content: "Ты отвечаешь только валидным JSON." }, { role: "user", content: prompt }], response_format: { type: "json_object" }, max_completion_tokens: 8000, ...extra })
      });
      let res = await ask({ reasoning_effort: "low" }), d = await res.json().catch(() => ({}));
      if (res.status === 400 && /reasoning/i.test(d.error?.message || "")) { res = await ask({}); d = await res.json().catch(() => ({})); }   // модель без параметра reasoning_effort
      if (!res.ok) {
        const m = d.error?.message || "неизвестная ошибка";
        const hint = res.status === 401 ? " Ключ неверный: создайте его на console.groq.com/keys (начинается с gsk_), вставьте в GROQ_API_KEY без пробелов и кавычек и заново задеплойте сайт."
          : res.status === 429 ? " Превышен лимит запросов Groq — подождите минуту и повторите."
          : res.status === 404 || /model/i.test(m) ? " Проверьте название модели (переменная GROQ_MODEL) в списке на console.groq.com/docs/models." : "";
        return J({ error: `Ошибка Groq API (${res.status}): ${m}.${hint}` }, 502);
      }
      const ch = d.choices?.[0], txt = String(ch?.message?.content || "").trim();
      const parse = t => { try { return JSON.parse(t); } catch { } const i = t.search(/[\[{]/); if (i < 0) return null; try { return JSON.parse(t.slice(i, t.lastIndexOf(t[i] === "[" ? "]" : "}") + 1)); } catch { return null; } };
      const o = parse(txt), arr = Array.isArray(o) ? o : o?.questions;
      if (!Array.isArray(arr)) return J({ error: ch?.finish_reason === "length" ? "Ответ ИИ оборвался — уменьшите материал или число вопросов" : "ИИ вернул ответ не в формате JSON, попробуйте ещё раз" }, 502);
      const qs = arr.flatMap(x => {
        const op = Array.isArray(x?.options) ? x.options.slice(0, 4).map(String) : [];
        return x?.q && op.length >= 2 && Number.isInteger(x.answer) && x.answer >= 0 && x.answer < op.length ? [{ q: String(x.q), o: op, a: x.answer, lvl: [1, 2, 3].includes(x.level) ? x.level : 2 }] : [];
      });
      if (!qs.length) return J({ error: "ИИ не вернул подходящих вопросов" }, 502);
      return J({ qs });
    }

    if (r === "tests") {
      if (post) { const uid = await who(); if (!uid) return no; const old = await get("tests/" + b.id); if (old && old.owner !== uid) return J({ error: "Чужой тест" }, 403); b.owner = uid; await put("tests/" + b.id, b); return J({ ok: 1 }); }
      if (id) { const t = await get("tests/" + id); return t ? J({ id: t.id, topic: t.topic, k: t.k, ready: t.qs.length >= t.k }) : J({ error: "Тест не найден" }, 404); }
      const uid = await who(); if (!uid) return no;
      return J({ tests: (await list("tests/")).filter(t => t.owner === uid) });
    }

    if (r === "monitor") { const uid = await who(); if (!uid) return no; const t = await get("tests/" + id); if (!t || t.owner !== uid) return J({ error: "Нет доступа" }, 403); return J({ test: t, attempts: await list("attempts/" + id + "_") }); }

    if (r === "retry" && post) { const uid = await who(); if (!uid) return no; const a = await get("attempts/" + b.id), t = a && await get("tests/" + a.testId); if (!t || t.owner !== uid) return J({ error: "Нет доступа" }, 403); await S().delete("attempts/" + b.id); return J({ ok: 1 }); }

    if (r === "start" && post) {                          // индивидуальный вариант выбирает сервер
      const t = await get("tests/" + b.testId), last = String(b.last || "").trim(), first = String(b.first || "").trim();
      if (!t || t.qs.length < t.k) return J({ error: "Тест не найден или не готов" }, 404);
      if (!last || !first) return J({ error: "Введите фамилию и имя" }, 400);
      const id2 = t.id + "_" + hash((last + "|" + first).toLowerCase().replace(/\s+/g, " "));
      let a = await get("attempts/" + id2);
      if (a?.status === "done") return J({ error: "Вы уже прошли этот тест. Повтор — только с разрешения учителя." }, 409);
      if (!a) {
        const u = (await get("usage/" + t.id)) || { c: {} }, used = u.c;      // счётчик показов вопросов: не нужно читать все попытки
        const c = t.qs.map((_, i) => [i, (used[i] || 0) + Math.random() * .99]).sort((x, y) => x[1] - y[1]).slice(0, t.k).map(x => x[0]);
        c.forEach(i => used[i] = (used[i] || 0) + 1); await put("usage/" + t.id, u);
        a = { id: id2, testId: t.id, last, first, status: "doing", start: Date.now(), ans: {}, sw: [], seq: 0, tok: crypto.randomUUID(),
          qs: shuf(c).map(i => ({ i, p: shuf(t.qs[i].o.map((_, j) => j)) })) };
        await put("attempts/" + id2, a);
      }
      return J({ id: a.id, tok: a.tok, topic: t.topic, qs: view(a, t), ans: a.ans, sw: a.sw, seq: a.seq || 0 });   // seq: при возврате в тест счётчик продолжается, а не начинается с 1
    }

    if (r === "sync" && post) {                           // клиент присылает ПОЛНОЕ состояние (ответы + события) — запросы не затирают друг друга
      const a = await mine(); if (!a || a.status !== "doing") return J({ error: "bad" }, 403);
      const seq = Number(b.seq) || 0; if (seq <= (a.seq || 0)) return J({ ok: 1 });   // устаревший запрос игнорируем
      a.seq = seq; a.ans = cleanAns(b.ans, a); a.sw = cleanSw(b.sw); await put("attempts/" + a.id, a); return J({ ok: 1 });
    }

    if (r === "answer" && post) {                         // совместимость со старой версией index.html
      const a = await mine(); if (!a || a.status !== "doing") return J({ error: "bad" }, 403);
      const qi = Number(b.qi), pos = Number(b.pos);
      if (Number.isInteger(qi) && a.qs[qi] && Number.isInteger(pos) && pos >= 0 && pos < a.qs[qi].p.length) { a.ans[qi] = pos; await put("attempts/" + a.id, a); }
      return J({ ok: 1 });
    }
    if (r === "event" && post) {                          // совместимость со старой версией index.html
      const a = await mine(); if (!a || a.status !== "doing" || !["hidden", "blur", "back"].includes(b.e)) return J({ error: "bad" }, 403);
      a.sw.push({ t: Date.now(), e: b.e }); await put("attempts/" + a.id, a); return J({ ok: 1 });
    }

    if (r === "finish" && post) {                         // итог считается по ответам из самого запроса и проверяется на сервере
      const a = await mine(); if (!a) return J({ error: "bad" }, 403);
      if (a.status === "done") return J({ error: "Тест уже завершён" }, 409);
      const t = await get("tests/" + a.testId);
      if (b.ans) a.ans = cleanAns(b.ans, a); if (Array.isArray(b.sw)) a.sw = cleanSw(b.sw);   // старый клиент не присылает ответы — берём сохранённые
      if (Object.keys(a.ans).length < a.qs.length) return J({ error: "Ответьте на все вопросы" }, 400);
      a.ok = a.qs.filter((e, i) => e.p[a.ans[i]] === t.qs[e.i].a).length; a.bad = t.k - a.ok; a.status = "done"; a.end = Date.now();
      await put("attempts/" + a.id, a); return J({ ok: a.ok, bad: a.bad, k: t.k });
    }
    return J({ error: "not found" }, 404);
  } catch (e) { return J({ error: String(e.message || e) }, 500); }
};
