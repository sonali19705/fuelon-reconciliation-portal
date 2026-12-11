import 'dotenv/config';
import { openDatabase,seed } from './db.js';
import { createApp } from './app.js';
const db=await openDatabase();
await seed(db);
const app=createApp(db,{secret:process.env.JWT_SECRET||(!process.env.DATABASE_URL?'local-development-only-change-this-secret-3221':undefined)});
app.listen(process.env.PORT||4000,'0.0.0.0',()=>console.log('FuelON portal running on port '+(process.env.PORT||4000)));
