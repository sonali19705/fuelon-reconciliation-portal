import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import 'dotenv/config';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export const permissions = ['PLACE_ORDER','APPROVE_ORDER','CREATE_INVOICE','APPROVE_INVOICE','RECORD_PAYMENT'];
export async function openDatabase({ memory = false } = {}) {
  const pool = !memory && process.env.DATABASE_URL ? new pg.Pool({connectionString:process.env.DATABASE_URL, ...(process.env.PG_SSL === 'true' ? {ssl:{rejectUnauthorized:true}} : {})}) : null;
  const localPath=process.env.LOCAL_DB_PATH || './data/fuelon';
  if(!pool && !memory) await mkdir(path.dirname(localPath),{recursive:true});
  const local = pool ? null : new PGlite(memory ? 'memory://' : localPath);
  if(local) await local.waitReady;
  const query = (sql, args=[]) => pool ? pool.query(sql,args) : local.query(sql,args);
  const exec = sql => pool ? pool.query(sql) : local.exec(sql);
  const transaction = async fn => {
    if(local) return local.transaction(tx=>fn({query:(sql,args=[])=>tx.query(sql,args)}));
    const client=await pool.connect();
    try { await client.query('BEGIN'); const result=await fn(client); await client.query('COMMIT'); return result; }
    catch(e){ await client.query('ROLLBACK'); throw e; } finally {client.release();}
  };
  const db={query,exec,transaction,close:()=>pool?pool.end():local.close()};
  await exec(`
CREATE TABLE IF NOT EXISTS organizations(id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS users(id BIGSERIAL PRIMARY KEY, org_id BIGINT REFERENCES organizations(id), name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('PLATFORM_ADMIN','CUSTOMER_ADMIN','TEAM_MEMBER')),
 permissions TEXT[] NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK((role='PLATFORM_ADMIN' AND org_id IS NULL) OR (role!='PLATFORM_ADMIN' AND org_id IS NOT NULL)));
CREATE UNIQUE INDEX IF NOT EXISTS one_customer_admin ON users(org_id) WHERE role='CUSTOMER_ADMIN';
CREATE TABLE IF NOT EXISTS orders(id BIGSERIAL PRIMARY KEY, org_id BIGINT NOT NULL REFERENCES organizations(id), placed_by BIGINT NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Approved','Invoiced')), total_paise BIGINT NOT NULL CHECK(total_paise>0),
 approved_by BIGINT REFERENCES users(id), approved_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS order_items(id BIGSERIAL PRIMARY KEY, order_id BIGINT NOT NULL REFERENCES orders(id), description TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>0), unit_paise BIGINT NOT NULL CHECK(unit_paise>0));
CREATE TABLE IF NOT EXISTS invoices(id BIGSERIAL PRIMARY KEY, order_id BIGINT NOT NULL UNIQUE REFERENCES orders(id), org_id BIGINT NOT NULL REFERENCES organizations(id),
 total_paise BIGINT NOT NULL CHECK(total_paise>0), status TEXT NOT NULL DEFAULT 'Draft' CHECK(status IN ('Draft','Approved')), created_by BIGINT NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), approved_by BIGINT REFERENCES users(id), approved_at TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS invoice_items(id BIGSERIAL PRIMARY KEY, invoice_id BIGINT NOT NULL REFERENCES invoices(id), description TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>0), unit_paise BIGINT NOT NULL CHECK(unit_paise>0));
CREATE TABLE IF NOT EXISTS payments(id BIGSERIAL PRIMARY KEY, invoice_id BIGINT NOT NULL REFERENCES invoices(id), org_id BIGINT NOT NULL REFERENCES organizations(id), mode TEXT NOT NULL CHECK(mode IN ('UPI','NEFT','Cheque','Cash')), reference TEXT NOT NULL,
 amount_paise BIGINT NOT NULL CHECK(amount_paise>0), paid_on DATE NOT NULL, recorded_by BIGINT NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(org_id,mode,reference));
CREATE TABLE IF NOT EXISTS notifications(id BIGSERIAL PRIMARY KEY, org_id BIGINT NOT NULL REFERENCES organizations(id), event TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL, payload JSONB, receipt JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS audit_logs(id BIGSERIAL PRIMARY KEY, org_id BIGINT REFERENCES organizations(id), actor_id BIGINT NOT NULL REFERENCES users(id), action TEXT NOT NULL, details TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS orders_org_date ON orders(org_id,created_at);
CREATE INDEX IF NOT EXISTS payments_invoice ON payments(invoice_id);
`);
  return db;
}
export async function seed(db) {
  await db.transaction(async tx=>{
    if((await tx.query('SELECT id FROM users LIMIT 1')).rows.length) return;
    const demo = process.env.SEED_DEMO === 'true' || !process.env.DATABASE_URL;
    const pwd = process.env.ADMIN_PASSWORD || (demo ? 'FuelonDemo123!' : null);
    if(!pwd) throw new Error('Set ADMIN_PASSWORD before initializing a production database.');
    const h=await bcrypt.hash(pwd,10);
    await tx.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'PLATFORM_ADMIN')",['Platform Admin',process.env.ADMIN_EMAIL||'admin@fuelon.demo',h]);
    if(!demo)return;
    for (const [name,email,team] of [['Horizon Logistics','horizon','Riya Patel'],['Meridian Transport','meridian','Aarav Shah']]) {
      const {rows:[org]}=await tx.query('INSERT INTO organizations(name) VALUES($1) RETURNING id',[name]);
      const {rows:[admin]}=await tx.query("INSERT INTO users(org_id,name,email,password_hash,role) VALUES($1,$2,$3,$4,'CUSTOMER_ADMIN') RETURNING id",[org.id,name+' Admin',email+'@fuelon.demo',h]);
      const {rows:[member]}=await tx.query("INSERT INTO users(org_id,name,email,password_hash,role,permissions) VALUES($1,$2,$3,$4,'TEAM_MEMBER',$5) RETURNING id",[org.id,team,email+'.team@fuelon.demo',h,['PLACE_ORDER']]);
      for(const [status,amount,desc,partial] of [['Invoiced',2400000,'Diesel fuel allocation',1200000],['Approved',1250000,'Fleet fuel order',0],['Pending',850000,'Fuel credit top-up',0]]){
        const {rows:[o]}=await tx.query('INSERT INTO orders(org_id,placed_by,status,total_paise,approved_by) VALUES($1,$2,$3,$4,$5) RETURNING id',[org.id,member.id,status,amount,status==='Pending'?null:admin.id]);
        await tx.query('INSERT INTO order_items(order_id,description,quantity,unit_paise) VALUES($1,$2,1,$3)',[o.id,desc,amount]);
        if(status==='Invoiced'){
          const {rows:[i]}=await tx.query("INSERT INTO invoices(order_id,org_id,total_paise,status,created_by,approved_by,approved_at) VALUES($1,$2,$3,'Approved',$4,$4,now()) RETURNING id",[o.id,org.id,amount,admin.id]);
          await tx.query('INSERT INTO invoice_items(invoice_id,description,quantity,unit_paise) VALUES($1,$2,1,$3)',[i.id,desc,amount]);
          await tx.query("INSERT INTO payments(invoice_id,org_id,mode,reference,amount_paise,paid_on,recorded_by) VALUES($1,$2,'NEFT',$3,$4,current_date,$5)",[i.id,org.id,'DEMO-'+i.id,partial,admin.id]);
        }
      }
    }
  });
}
