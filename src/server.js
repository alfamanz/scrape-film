import { createApp } from './backend.js';

const app = createApp();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

app.listen(PORT, HOST, () => {
  console.log(`scrape-film backend listening on http://${HOST}:${PORT}`);
});

export default app;
