# Смарт-урок

Папки: `public/index.html` (сайт), `netlify/functions/api.mjs` (сервер: ИИ, база, проверка ответов).

## Запуск (один сервис — Netlify, бесплатный тариф)
1. Создайте аккаунт на github.com и новый репозиторий; загрузите в него ВСЕ файлы этой папки (Add file → Upload files).
2. На netlify.com: Add new site → Import an existing project → GitHub → выберите репозиторий → Deploy.
3. Site configuration → Environment variables → добавьте:
   - GROQ_API_KEY — ключ с console.groq.com/keys (начинается с gsk_), без пробелов и кавычек
   - GROQ_MODEL — необязательно: название модели (по умолчанию openai/gpt-oss-120b)
4. Deploys → Trigger deploy → Deploy site (чтобы переменные подхватились).
5. Откройте адрес сайта (вида имя.netlify.app) → «Учитель» → «Зарегистрироваться» (имя, фамилия, email, пароль). Дальше вход по email и паролю; тесты каждого учителя хранятся в его аккаунте.

Данные хранятся в Netlify Blobs (включено автоматически). Ключ ИИ и ответы тестов остаются на сервере.
