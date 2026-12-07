import { getStore } from "@netlify/blobs";
import { scryptSync, randomBytes, createHash, timingSafeEqual } from "node:crypto";

export const config = { path: "/api/*" };

const S = () => getStore("smart-urok");
const J = (o, s = 200) =>
  new Response(JSON.stringify(o), {
    status: s,
    headers: { "content-type": "application/json" },
  });
const get = (k) => S().get(k, { type: "json" });
const put = (k, v) => S().setJSON(k, v);
const list = async (p) => {
  const { blobs } = await S().list({ prefix: p });
  return (await Promise.all(blobs.map((b) => get(b.key)))).filter(Boolean);
};
const shuf = (a) => {
  a = [...a];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const hash = (s) => {
  let h = 5381;
  for (const c of s) h = (h * 33 ^ c.charCodeAt(0)) >>> 0;
  return h.toString(36);
};
const view = (a, t) =>
  a.qs.map((e) => ({
    q: t.qs[e.i].q,
    o: e.p.map((j) => t.qs[e.i].o[j]),
  }));
const uidOf = (e) => createHash("sha256").update(e).digest("hex").slice(0, 32);
const pwHash = (p, salt) => scryptSync(p, salt, 32).toString("hex");
const session = async (u) => {
  const t = crypto.randomUUID() + crypto.randomUUID();
  await put("sessions/" + t, { uid: u.id, exp: Date.now() + 90 * 864e5 });
  return t;
};
const no = J({ error: "Нужен пароль учителя" }, 401);
export default async (req) => {
  const [r, id] = new URL(req.url).pathname
    .replace(/^\/api\//, "")
    .split("/");
  const post = req.method === "POST";
  const b = post ? await req.json().catch(() => ({})) : {};
  const tok = req.headers.get("x-key");
  const sess = tok ? await get("sessions/" + tok) : null;
  const uid = sess && sess.exp > Date.now() ? sess.uid : null;
  const T = !!uid;

  const mine = async () => {
    const a = await get("attempts/" + b.id);
    return a && a.tok === b.tok ? a : null;
  };

  try {
    if (r === "ping") return J({ ok: T });

    if (r === "register" && post) {
      const email = String(b.email || "").trim().toLowerCase();
      const first = String(b.first || "").trim();
      const last = String(b.last || "").trim();
      const pw = String(b.password || "");

      if (!/^\S+@\S+\.\S+$/.test(email) || !first || !last)
        return J({ error: "Заполните имя, фамилию и корректный email" }, 400);
      if (pw.length < 6)
        return J({ error: "Пароль — минимум 6 символов" }, 400);

      const id = uidOf(email);
      if (await get("users/" + id))
        return J({ error: "Этот email уже зарегистрирован. Нажмите «Войти»." }, 409);

      const salt = randomBytes(16).toString("hex");
      const u = {
        id, email, first, last, salt,
        hash: pwHash(pw, salt),
        created: Date.now(),
      };
      await put("users/" + id, u);
      return J({ token: await session(u), name: first });
    }

    if (r === "login" && post) {
      const u = await get(
        "users/" + uidOf(String(b.email || "").trim().toLowerCase())
      );
      const ok = u && timingSafeEqual(
        Buffer.from(pwHash(String(b.password || ""), u.salt), "hex"),
        Buffer.from(u.hash, "hex")
      );
      if (!ok) return J({ error: "Неверный email или пароль" }, 401);
      return J({ token: await session(u), name: u.first });
    }

    if (r === "generate" && post) {
      if (!T) return no;

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey)
        return J({
          error: "На сервере не задана переменная GEMINI_API_KEY (Netlify → Environment variables)"
        }, 500);

      const target = Math.min(
        30, Math.max(3, Math.round(Number(b.target)) || 12)
      );

      const prompt = `Ты помощник учителя. Используя ТОЛЬКО приведённый материал урока, составь ${target} тестовых вопросов, в каждом ровно 4 варианта ответа и один верный. Проверяй понимание (причины, применение, порядок шагов, примеры), а не только определения. Смешай уровни сложности: 1 лёгкий, 2 средний, 3 сложный. Не выходи за рамки материала. Сфокусируйся на ${b.part === 2 ? "второй" : "первой"} половине материала. Верни ТОЛЬКО JSON-массив без пояснений: [{"q":"...","options":["...","...","...","..."],"answer":0,"level":1}], answer — индекс верного варианта.
Тема: ${String(b.topic || "")}
Материал:
${String(b.material || "").slice(0, 14000)}`;
            const endpoint =
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [
            { role: "user", parts: [{ text: prompt }] }
          ],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.4,
            maxOutputTokens: 8000,
          },
        }),
      });

      const d = await res.json().catch(() => ({}));

      if (!res.ok) {
        const message =
          d.error?.message || "Неизвестная ошибка Google Gemini API";
        return J({
          error: "Ошибка Gemini API (" + res.status + "): " + message
        }, 502);
      }

      const txt = (d.candidates?.[0]?.content?.parts || [])
        .map((x) => x.text || "")
        .join("");

      let arr = null;
      try {
        arr = JSON.parse(txt);
      } catch {}

      if (!Array.isArray(arr))
        return J({
          error:
            d.candidates?.[0]?.finishReason === "MAX_TOKENS"
              ? "Ответ ИИ оборвался — уменьшите материал или число вопросов"
              : "Gemini вернул ответ не в формате JSON, попробуйте ещё раз"
        }, 502);

      const qs = arr.flatMap((x) => {
        const o = Array.isArray(x?.options)
          ? x.options.slice(0, 4).map(String)
          : [];

        return x?.q &&
          o.length === 4 &&
          Number.isInteger(x.answer) &&
          x.answer >= 0 &&
          x.answer < o.length
          ? [{
              q: String(x.q),
              o,
              a: x.answer,
              lvl: [1, 2, 3].includes(x.level) ? x.level : 2,
            }]
          : [];
      });

      if (!qs.length)
        return J({ error: "Gemini не вернул подходящих вопросов" }, 502);

      return J({ qs });
    }

    if (r === "tests") {
      if (post) {
        if (!T) return no;
        const old = await get("tests/" + b.id);
        if (old && old.owner !== uid)
          return J({ error: "Чужой тест" }, 403);
        b.owner = uid;
        await put("tests/" + b.id, b);
        return J({ ok: 1 });
      }

      if (id) {
        const t = await get("tests/" + id);
        return t
          ? J({
              id: t.id,
              topic: t.topic,
              k: t.k,
              ready: t.qs.length >= t.k
            })
          : J({ error: "Тест не найден" }, 404);
      }

      if (!T) return no;
      return J({
        tests: (await list("tests/")).filter((t) => t.owner === uid)
      });
    }

    if (r === "monitor") {
      if (!T) return no;
      const t = await get("tests/" + id);
      if (!t || t.owner !== uid)
        return J({ error: "Нет доступа" }, 403);
      return J({
        test: t,
        attempts: await list("attempts/" + id + "_")
      });
    } 
      if (r === "retry" && post) {
      if (!T) return no;
      const a = await get("attempts/" + b.id);
      const t = a && await get("tests/" + a.testId);
      if (!t || t.owner !== uid)
        return J({ error: "Нет доступа" }, 403);
      await S().delete("attempts/" + b.id);
      return J({ ok: 1 });
    }

    if (r === "start" && post) {
      const t = await get("tests/" + b.testId);
      const last = String(b.last || "").trim();
      const first = String(b.first || "").trim();

      if (!t || t.qs.length < t.k)
        return J({ error: "Тест не найден или не готов" }, 404);
      if (!last || !first)
        return J({ error: "Введите фамилию и имя" }, 400);

      const id2 = t.id + "_" +
        hash((last + "|" + first).toLowerCase().replace(/\s+/g, " "));
      let a = await get("attempts/" + id2);

      if (a?.status === "done")
        return J({
          error: "Вы уже прошли этот тест. Повтор — только с разрешения учителя."
        }, 409);

      if (!a) {
        const used = {};
        (await list("attempts/" + t.id + "_")).forEach((x) =>
          x.qs.forEach((e) => {
            used[e.i] = (used[e.i] || 0) + 1;
          })
        );

        const c = t.qs
          .map((_, i) => [i, (used[i] || 0) + Math.random() * 0.99])
          .sort((x, y) => x[1] - y[1])
          .slice(0, t.k)
          .map((x) => x[0]);

        a = {
          id: id2,
          testId: t.id,
          last,
          first,
          status: "doing",
          start: Date.now(),
          ans: {},
          sw: [],
          tok: crypto.randomUUID(),
          qs: shuf(c).map((i) => ({
            i,
            p: shuf(t.qs[i].o.map((_, j) => j)),
          })),
        };
        await put("attempts/" + id2, a);
      }

      return J({
        id: a.id,
        tok: a.tok,
        topic: t.topic,
        qs: view(a, t),
        ans: a.ans,
      });
    }

    if (r === "answer" && post) {
      const a = await mine();
      if (!a || a.status !== "doing")
        return J({ error: "bad" }, 403);
      a.ans[b.qi] = b.pos;
      await put("attempts/" + a.id, a);
      return J({ ok: 1 });
    }

    if (r === "event" && post) {
      const a = await mine();
      if (!a || a.status !== "doing" ||
          !["hidden", "blur", "back"].includes(b.e))
        return J({ error: "bad" }, 403);
      a.sw.push({ t: Date.now(), e: b.e });
      await put("attempts/" + a.id, a);
      return J({ ok: 1 });
    }

    if (r === "finish" && post) {
      const a = await mine();
      if (!a || a.status !== "doing")
        return J({ error: "bad" }, 403);
      const t = await get("tests/" + a.testId);

      if (Object.keys(a.ans).length < a.qs.length)
        return J({ error: "Ответьте на все вопросы" }, 400);

      a.ok = a.qs.filter(
        (e, i) => e.p[a.ans[i]] === t.qs[e.i].a
      ).length;
      a.bad = t.k - a.ok;
      a.status = "done";
      a.end = Date.now();

      await put("attempts/" + a.id, a);
      return J({ ok: a.ok, bad: a.bad, k: t.k });
    }

    return J({ error: "not found" }, 404);
  } catch (e) {
    return J({ error: String(e.message || e) }, 500);
  }
};
