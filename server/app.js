import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import path from 'node:path';
import { permissions } from './db.js';
import { simulateWhatsApp } from './whatsapp.js';
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
const clean=(x,n=150)=>typeof x==='string'?x.trim().slice(0,n):'';
const id=x=>{if(!/^\d+$/.test(String(x))||!Number.isSafeInteger(Number(x))||Number(x)<1)fail(400,'Invalid ID');return Number(x)};
const money=x=>{const n=String(x);if(!/^\d{1,9}(\.\d{1,2})?$/.test(n))fail(400,'Enter a valid amount (up to 2 decimals)');const [a,b='']=n.split('.');const p=Number(a)*100+Number(b.padEnd(2,'0'));if(p<=0)fail(400,'Amount must be positive');return p};
const date=x=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(String(x))||isNaN(Date.parse(x))||new Date(x).toISOString().slice(0,10)!==x)fail(400,'Invalid date');return x};
const role=(u,...roles)=>{if(!roles.includes(u.role))fail(403,'You do not have permission for this action')};
const allow=(u,p)=>{if(u.role!=='CUSTOMER_ADMIN' && !(u.role==='TEAM_MEMBER'&&u.permissions.includes(p)))fail(403,'You do not have permission for this action')};
const scoped=(u,org)=>{if(u.role!=='PLATFORM_ADMIN'&&String(u.org_id)!==String(org))fail(404,'Record not found')};
const one=async(db,sql,args=[])=>{const r=(await db.query(sql,args)).rows[0];if(!r)fail(404,'Record not found');return r};
const audit=(db,u,org,action,details)=>db.query('INSERT INTO audit_logs(org_id,actor_id,action,details) VALUES($1,$2,$3,$4)',[org,u.id,action,details]);
const notify=async(db,org,event,message)=>{const sent=await simulateWhatsApp({organizationId:org,event,text:message});await db.query("INSERT INTO notifications(org_id,event,message,status,payload,receipt) VALUES($1,$2,$3,$4,$5,$6)",[org,event,message,sent.status,JSON.stringify(sent.request),JSON.stringify(sent.receipt)]);};
const fmt=p=> '₹'+(Number(p)/100).toFixed(2);
const account=body=>{
 const name=clean(body.name),email=clean(body.email).toLowerCase(),password=body.password;
 if(!name||!/^\S+@\S+\.\S+$/.test(email)||typeof password!=='string'||password.length<8||password.length>72)fail(400,'Name, valid email and password (8–72 characters) are required');
 return {name,email,password};
};
const perms=x=>{if(!Array.isArray(x)||x.some(p=>!permissions.includes(p)))fail(400,'Invalid permissions');return [...new Set(x)]};
export function createApp(db,{secret=process.env.JWT_SECRET}={}){
 if(!secret||secret.length<32)throw Error('Set JWT_SECRET to a random 32+ character string.');
 const app=express();
 app.disable('x-powered-by');app.use(express.json({limit:'100kb'}));
 app.use((req,res,next)=>{res.set('X-Content-Type-Options','nosniff');res.set('Referrer-Policy','no-referrer');next()});
 app.post('/api/login',async(req,res)=>{
   const email=clean(req.body.email).toLowerCase();
   const u=(await db.query('SELECT * FROM users WHERE email=$1',[email])).rows[0];
   if(!u||typeof req.body.password!=='string'||!await bcrypt.compare(req.body.password,u.password_hash))fail(401,'Invalid email or password');
   res.json({token:jwt.sign({sub:String(u.id)},secret,{expiresIn:'8h',algorithm:'HS256'})});
 });
 app.use('/api',async(req,res,next)=>{
   try{
     const token=req.headers.authorization?.split(' ')[1];
     const {sub}=jwt.verify(token,secret,{algorithms:['HS256']});
     req.user=await one(db,'SELECT id,name,email,role,org_id,permissions FROM users WHERE id=$1',[sub]);next();
   }catch{res.status(401).json({error:'Please sign in again.'})}
 });
 app.get('/api/me',async(req,res)=>res.json(req.user));
 app.get('/api/organizations',async(req,res)=>{
   const u=req.user;res.json((await db.query('SELECT o.*, u.name AS admin_name,u.email AS admin_email FROM organizations o LEFT JOIN users u ON u.org_id=o.id AND u.role=\'CUSTOMER_ADMIN\''+(u.role==='PLATFORM_ADMIN'?'':' WHERE o.id=$1')+' ORDER BY o.name',u.role==='PLATFORM_ADMIN'?[]:[u.org_id])).rows);
 });
 app.post('/api/organizations',async(req,res)=>{
   role(req.user,'PLATFORM_ADMIN');const a=account(req.body);const orgName=clean(req.body.orgName);
   if(!orgName)fail(400,'Organization name is required');
   const hash=await bcrypt.hash(a.password,10);
   const r=await db.transaction(async tx=>{
     const o=await one(tx,'INSERT INTO organizations(name) VALUES($1) RETURNING id,name',[orgName]);
     await tx.query("INSERT INTO users(org_id,name,email,password_hash,role) VALUES($1,$2,$3,$4,'CUSTOMER_ADMIN')",[o.id,a.name,a.email,hash]);
     await audit(tx,req.user,o.id,'Organization created',orgName+' • Admin '+a.email);return o;
   });res.status(201).json(r);
 });
 app.get('/api/team',async(req,res)=>{
   role(req.user,'CUSTOMER_ADMIN');
   res.json((await db.query("SELECT id,name,email,permissions,created_at FROM users WHERE org_id=$1 AND role='TEAM_MEMBER' ORDER BY id",[req.user.org_id])).rows);
 });
 app.post('/api/team',async(req,res)=>{
   const u=req.user;role(u,'CUSTOMER_ADMIN');const a=account(req.body),p=perms(req.body.permissions||[]);const hash=await bcrypt.hash(a.password,10);
   const r=await db.transaction(async tx=>{
     const member=await one(tx,"INSERT INTO users(org_id,name,email,password_hash,role,permissions) VALUES($1,$2,$3,$4,'TEAM_MEMBER',$5) RETURNING id,name,email,permissions",[u.org_id,a.name,a.email,hash,p]);
     await audit(tx,u,u.org_id,'Team member created',a.email+' • '+p.join(', '));return member;
   });res.status(201).json(r);
 });
 app.patch('/api/team/:id',async(req,res)=>{
   const u=req.user;role(u,'CUSTOMER_ADMIN');const p=perms(req.body.permissions);
   const r=await db.transaction(async tx=>{
     const old=await one(tx,"SELECT id,email,permissions FROM users WHERE id=$1 AND org_id=$2 AND role='TEAM_MEMBER' FOR UPDATE",[id(req.params.id),u.org_id]);
     const updated=await one(tx,'UPDATE users SET permissions=$1 WHERE id=$2 RETURNING id,name,email,permissions',[p,old.id]);
     await audit(tx,u,u.org_id,'Permissions updated',old.email+': '+old.permissions.join(', ')+' → '+p.join(', '));return updated;
   });res.json(r);
 });
 app.get('/api/users',async(req,res)=>{
   const u=req.user;res.json((await db.query('SELECT id,name,org_id FROM users WHERE org_id IS NOT NULL'+(u.role==='PLATFORM_ADMIN'?'':' AND org_id=$1')+' ORDER BY name',u.role==='PLATFORM_ADMIN'?[]:[u.org_id])).rows);
 });
 async function ledger(req){
   const u=req.user,q=req.query,args=[],where=[];const add=(s,x)=>{args.push(x);where.push(s.replace('?', '$'+args.length))};
   if(u.role!=='PLATFORM_ADMIN')add('o.org_id=?',u.org_id);
   else if(q.org)add('o.org_id=?',id(q.org));
   if(q.status){if(!['Pending','Approved','Invoiced'].includes(q.status))fail(400,'Invalid status');add('o.status=?',q.status)}
   if(q.user)add('o.placed_by=?',id(q.user));
   if(q.from)add("o.created_at >= (?::date::timestamp AT TIME ZONE 'Asia/Kolkata')",date(q.from));
   if(q.to)add("o.created_at < ((?::date + interval '1 day') AT TIME ZONE 'Asia/Kolkata')",date(q.to));
   if(q.search){args.push('%'+clean(q.search).toLowerCase()+'%');let p='$'+args.length;where.push(`(lower(g.name) LIKE ${p} OR lower(u.name) LIKE ${p} OR ('ORD-'||o.id::text) ILIKE ${p} OR EXISTS(SELECT 1 FROM order_items oi WHERE oi.order_id=o.id AND lower(oi.description) LIKE ${p}))`)}
   return (await db.query(`SELECT o.id,o.org_id,g.name AS organization,o.status,o.created_at,o.total_paise,u.name AS placed_by,u.id AS placed_by_id,i.id AS invoice_id,i.status AS invoice_status,
     CASE WHEN i.status='Approved' THEN i.total_paise ELSE 0 END AS invoiced_paise,
     COALESCE(p.paid,0) AS paid_paise, CASE WHEN i.status='Approved' THEN i.total_paise-COALESCE(p.paid,0) ELSE 0 END AS balance_paise
     FROM orders o JOIN organizations g ON g.id=o.org_id JOIN users u ON u.id=o.placed_by LEFT JOIN invoices i ON i.order_id=o.id
     LEFT JOIN (SELECT invoice_id,SUM(amount_paise) AS paid FROM payments GROUP BY invoice_id) p ON p.invoice_id=i.id
     ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY o.created_at DESC,o.id DESC`,args)).rows;
 }
 app.get('/api/ledger',async(req,res)=>res.json(await ledger(req)));
 app.get('/api/ledger.csv',async(req,res)=>{
   const rows=await ledger(req);const csv=v=>{let s=String(v??'');if(/^[\s]*[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
   const lines=[['Order','Organization','Placed by','Created at (UTC)','Order status','Invoice','Invoice status','Ordered (INR)','Invoiced (INR)','Paid (INR)','Balance due (INR)'],...rows.map(r=>['ORD-'+r.id,r.organization,r.placed_by,new Date(r.created_at).toISOString(),r.status,r.invoice_id?'INV-'+r.invoice_id:'',r.invoice_status,...['total_paise','invoiced_paise','paid_paise','balance_paise'].map(k=>(Number(r[k])/100).toFixed(2))])];
   res.set('Content-Type','text/csv; charset=utf-8').set('Content-Disposition','attachment; filename="reconciliation-ledger.csv"').send(lines.map(r=>r.map(csv).join(',')).join('\r\n'));
 });
 app.get('/api/orders/:id',async(req,res)=>{
   const order=await one(db,'SELECT o.*,u.name AS placed_by_name,g.name AS organization FROM orders o JOIN users u ON u.id=o.placed_by JOIN organizations g ON g.id=o.org_id WHERE o.id=$1',[id(req.params.id)]);scoped(req.user,order.org_id);
   const items=(await db.query('SELECT * FROM order_items WHERE order_id=$1 ORDER BY id',[order.id])).rows;
   const invoice=(await db.query('SELECT i.*,u.name AS created_by_name FROM invoices i JOIN users u ON u.id=i.created_by WHERE order_id=$1',[order.id])).rows[0];
   const invoiceItems=invoice?(await db.query('SELECT * FROM invoice_items WHERE invoice_id=$1 ORDER BY id',[invoice.id])).rows:[];
   const payments=invoice?(await db.query('SELECT p.*,u.name AS recorded_by_name FROM payments p JOIN users u ON u.id=p.recorded_by WHERE invoice_id=$1 ORDER BY p.created_at DESC',[invoice.id])).rows:[];
   res.json({order,items,invoice,invoiceItems,payments});
 });
 app.post('/api/orders',async(req,res)=>{
   const u=req.user;allow(u,'PLACE_ORDER');const items=req.body.items;
   if(!Array.isArray(items)||!items.length||items.length>100)fail(400,'Include 1–100 line items');
   const parsed=items.map(x=>{const description=clean(x.description);const quantity=Number(x.quantity);if(!description||!Number.isInteger(quantity)||quantity<1||quantity>100000)fail(400,'Invalid item description or quantity');return {description,quantity,unit:money(x.unitPrice)}});
   const total=parsed.reduce((s,i)=>s+i.quantity*i.unit,0);if(!Number.isSafeInteger(total)||total>1e14)fail(400,'Order amount is too large');
   const o=await db.transaction(async tx=>{
     const o=await one(tx,'INSERT INTO orders(org_id,placed_by,total_paise) VALUES($1,$2,$3) RETURNING *',[u.org_id,u.id,total]);
     for(const i of parsed)await tx.query('INSERT INTO order_items(order_id,description,quantity,unit_paise) VALUES($1,$2,$3,$4)',[o.id,i.description,i.quantity,i.unit]);
     await audit(tx,u,u.org_id,'Order placed','ORD-'+o.id+' • '+fmt(total));await notify(tx,u.org_id,'Order placed','🛒 Order ORD-'+o.id+' placed by '+u.name+'\nAmount: '+fmt(total)+'\nStatus: Pending');return o;
   });res.status(201).json(o);
 });
 app.post('/api/orders/:id/approve',async(req,res)=>{
   const u=req.user;allow(u,'APPROVE_ORDER');const o=await db.transaction(async tx=>{
     const o=await one(tx,'SELECT * FROM orders WHERE id=$1 AND org_id=$2 FOR UPDATE',[id(req.params.id),u.org_id]);
     if(o.status!=='Pending')fail(409,'Only pending orders can be approved');
     await tx.query("UPDATE orders SET status='Approved',approved_by=$1,approved_at=now() WHERE id=$2",[u.id,o.id]);
     await audit(tx,u,u.org_id,'Order approved','ORD-'+o.id);await notify(tx,u.org_id,'Order approved','✅ Order ORD-'+o.id+' approved by '+u.name+'\nAmount: '+fmt(o.total_paise));return {id:o.id,status:'Approved'};
   });res.json(o);
 });
 app.post('/api/orders/:id/invoice',async(req,res)=>{
   const u=req.user;allow(u,'CREATE_INVOICE');const i=await db.transaction(async tx=>{
     const o=await one(tx,'SELECT * FROM orders WHERE id=$1 AND org_id=$2 FOR UPDATE',[id(req.params.id),u.org_id]);
     if(o.status!=='Approved')fail(409,'Approve the order before invoicing');
     if((await tx.query('SELECT id FROM invoices WHERE order_id=$1',[o.id])).rows.length)fail(409,'Invoice already exists');
     const i=await one(tx,'INSERT INTO invoices(order_id,org_id,total_paise,created_by) VALUES($1,$2,$3,$4) RETURNING *',[o.id,u.org_id,o.total_paise,u.id]);
     await tx.query('INSERT INTO invoice_items(invoice_id,description,quantity,unit_paise) SELECT $1,description,quantity,unit_paise FROM order_items WHERE order_id=$2',[i.id,o.id]);
     await audit(tx,u,u.org_id,'Invoice drafted','INV-'+i.id+' • ORD-'+o.id);return i;
   });res.status(201).json(i);
 });
 app.post('/api/invoices/:id/approve',async(req,res)=>{
   const u=req.user;allow(u,'APPROVE_INVOICE');const i=await db.transaction(async tx=>{
     const i=await one(tx,'SELECT * FROM invoices WHERE id=$1 AND org_id=$2 FOR UPDATE',[id(req.params.id),u.org_id]);
     if(i.status!=='Draft')fail(409,'Invoice is already approved');
     await tx.query("UPDATE invoices SET status='Approved',approved_by=$1,approved_at=now() WHERE id=$2",[u.id,i.id]);
     await tx.query("UPDATE orders SET status='Invoiced' WHERE id=$1",[i.order_id]);
     await audit(tx,u,u.org_id,'Invoice approved','INV-'+i.id);return {id:i.id,status:'Approved'};
   });res.json(i);
 });
 app.post('/api/invoices/:id/payments',async(req,res)=>{
   const u=req.user;allow(u,'RECORD_PAYMENT');const {mode}=req.body;const ref=clean(req.body.reference),amount=money(req.body.amount),paidOn=date(req.body.date);
   if(!['UPI','NEFT','Cheque','Cash'].includes(mode)||!ref)fail(400,'Payment mode and reference are required');
   if(paidOn>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'}))fail(400,'Payment date cannot be in the future');
   const p=await db.transaction(async tx=>{
     const i=await one(tx,'SELECT * FROM invoices WHERE id=$1 AND org_id=$2 FOR UPDATE',[id(req.params.id),u.org_id]);
     if(i.status!=='Approved')fail(409,'Approve the invoice before recording payment');
     const {rows:[sum]}=await tx.query('SELECT COALESCE(SUM(amount_paise),0) AS paid FROM payments WHERE invoice_id=$1',[i.id]);
     const due=Number(i.total_paise)-Number(sum.paid);if(amount>due)fail(409,'Payment exceeds outstanding balance of '+fmt(due));
     const p=await one(tx,'INSERT INTO payments(invoice_id,org_id,mode,reference,amount_paise,paid_on,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[i.id,u.org_id,mode,ref,amount,paidOn,u.id]);
     await audit(tx,u,u.org_id,'Payment recorded','INV-'+i.id+' • '+fmt(amount)+' • '+mode+' '+ref);
     await notify(tx,u.org_id,'Payment recorded','💳 Payment received for INV-'+i.id+'\nAmount: '+fmt(amount)+'\nMode: '+mode+' • Ref: '+ref+'\nBalance due: '+fmt(due-amount));return p;
   });res.status(201).json(p);
 });
 for(const [route,table] of [['notifications','notifications'],['audit','audit_logs']])app.get('/api/'+route,async(req,res)=>{
   const u=req.user;
   const rows=(await db.query(`SELECT l.*,g.name AS organization${table==='audit_logs'?',u.name AS actor':''} FROM ${table} l LEFT JOIN organizations g ON g.id=l.org_id ${table==='audit_logs'?'JOIN users u ON u.id=l.actor_id':''}${u.role==='PLATFORM_ADMIN'?'':' WHERE l.org_id=$1'} ORDER BY l.id DESC LIMIT 200`,u.role==='PLATFORM_ADMIN'?[]:[u.org_id])).rows;res.json(rows);
 });
 app.use('/api',(_req,res)=>res.status(404).json({error:'API route not found'}));
 app.use(express.static(path.resolve('dist')));
 app.get(/.*/,(_req,res)=>res.sendFile(path.resolve('dist/index.html')));
 app.use((err,req,res,next)=>{const status=err.status||(err.code==='23505'?409:500);if(status===500)console.error(err);res.status(status).json({error:status===500?'Unexpected server error':err.code==='23505'?'This record already exists. Use a unique name, email or payment reference.':err.message})});
 return app;
}
