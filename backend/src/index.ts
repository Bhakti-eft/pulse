import { initDatabase } from './db.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || 'pulse.db';

const db = initDatabase(DB_PATH);
const app = createApp({ db });

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Pulse backend listening on http://0.0.0.0:${PORT}`);
});
