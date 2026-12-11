# Swotify – Parent Assistant

A standalone parent conversation screen. It does not connect to Swotify Plus or to an AI API.

Replies and the student information panel are handled in the browser so the interface can be used and reviewed before the next stage.

## Run

Start the backend in one terminal:

```bash
cd backend
npm install
npm run dev
```

Start the frontend in another terminal, from the project root:

```bash
npm install
npm run dev
```

The app is usually at http://localhost:5173. The frontend dev server forwards `/api` to the backend at http://localhost:3001, so API keys stay in `backend/.env` and are not sent to the browser.

Check the backend with http://localhost:3001/api/health. Copy `backend/.env.example` to `backend/.env` if that file is missing.
