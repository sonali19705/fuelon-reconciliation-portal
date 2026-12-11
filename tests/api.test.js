import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase,seed} from '../server/db.js';
import {createApp} from '../server/app.js';

test('full reconciliation workflow and access control',async t=>{
 const db=await openDatabase({memory:true});await seed(db);
 const app=createApp(db,{secret:'test-secret-32-characters-at-least-long'});
 const server=app.listen(0);await new Promise(r=>server.on('listening',r));
 t.after(async()=>{await new Promise(r=>server.close(r));await db.close()});
 const base='http://127.0.0.1:'+server.address().port+'/api';
 async function request(path,token,method='GET',body){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:r.headers.get('content-type')?.includes('text/csv')?await r.text():await r.json()}}
 const login=async email=>{const r=await request('/login',null,'POST',{email,password:'FuelonDemo123!'});assert.equal(r.status,200);return r.data.token};
 const platform=await login('admin@fuelon.demo'),admin=await login('horizon@fuelon.demo'),member=await login('horizon.team@fuelon.demo'),other=await login('meridian@fuelon.demo');
 let order,invoice,newOrg,newMember;
 await t.test('unauthenticated and invalid login rejected',async()=>{
  assert.equal((await request('/ledger')).status,401);
  assert.equal((await request('/login',null,'POST',{email:'admin@fuelon.demo',password:'bad'})).status,401);
 });
 await t.test('platform sees both tenants; customer sees only own',async()=>{
  const a=await request('/ledger',platform),b=await request('/ledger',admin);
  assert.equal(a.data.length,6);assert.equal(b.data.length,3);assert.ok(b.data.every(r=>r.organization==='Horizon Logistics'));
  assert.equal((await request('/ledger?org=2',admin)).data.length,3);
 });
 await t.test('platform creates organization and assigned customer admin',async()=>{
  const r=await request('/organizations',platform,'POST',{orgName:'Test Fleet',name:'Test Admin',email:'testadmin@example.com',password:'FleetSafe123'});assert.equal(r.status,201);newOrg=r.data.id;
  assert.equal((await request('/organizations',admin,'POST',{orgName:'Forbidden'})).status,403);
  assert.ok((await request('/organizations',platform)).data.some(o=>String(o.id)===String(newOrg)&&o.admin_email==='testadmin@example.com'));
 });
 await t.test('member places an itemized order with precise paise',async()=>{
  const r=await request('/orders',member,'POST',{items:[{description:'Diesel',quantity:3,unitPrice:'100.01'},{description:'Service',quantity:1,unitPrice:'49.97'}]});
  assert.equal(r.status,201);assert.equal(Number(r.data.total_paise),35000);order=r.data.id;
 });
 await t.test('cross-tenant isolation and missing permission enforcement',async()=>{
  assert.equal((await request('/orders/'+order,other)).status,404);
  assert.equal((await request('/orders/'+order+'/approve',other,'POST',{})).status,404);
  assert.equal((await request('/orders/'+order+'/approve',member,'POST',{})).status,403);
  assert.equal((await request('/orders/'+order+'/invoice',admin,'POST',{})).status,409);
 });
 await t.test('approval and duplicate prevention',async()=>{
  assert.equal((await request('/orders/'+order+'/approve',admin,'POST',{})).status,200);
  assert.equal((await request('/orders/'+order+'/approve',admin,'POST',{})).status,409);
  const r=await request('/orders/'+order+'/invoice',admin,'POST',{});assert.equal(r.status,201);invoice=r.data.id;
  assert.equal((await request('/orders/'+order+'/invoice',admin,'POST',{})).status,409);
  const detail=(await request('/orders/'+order,admin)).data;assert.equal(detail.invoiceItems.length,2);assert.equal(detail.invoice.status,'Draft');
 });
 const pay=(amount,reference='UTR-001',token=admin)=>request('/invoices/'+invoice+'/payments',token,'POST',{mode:'UPI',reference,amount,date:new Date().toISOString().slice(0,10)});
 await t.test('draft invoice cannot be paid; approval advances order',async()=>{
  assert.equal((await pay('50')).status,409);
  assert.equal((await request('/invoices/'+invoice+'/approve',member,'POST',{})).status,403);
  assert.equal((await request('/invoices/'+invoice+'/approve',admin,'POST',{})).status,200);
  assert.equal((await request('/orders/'+order,admin)).data.order.status,'Invoiced');
 });
 await t.test('partial payments, duplicate reference and cross-tenant payment',async()=>{
  assert.equal((await pay('100','UTR-001',other)).status,404);
  assert.equal((await pay('100','UTR-001',member)).status,403);
  assert.equal((await pay('100')).status,201);
  assert.equal((await pay('100')).status,409);
  assert.equal((await pay('251','UTR-002')).status,409);
  const row=(await request('/ledger',admin)).data.find(r=>String(r.id)===String(order));
  assert.deepEqual([row.invoiced_paise,row.paid_paise,row.balance_paise].map(Number),[35000,10000,25000]);
 });
 await t.test('concurrent payments cannot overpay',async()=>{
  const results=await Promise.all([pay('200','UTR-002'),pay('200','UTR-003')]);assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
  assert.equal((await pay('50','UTR-004')).status,201);
  const row=(await request('/ledger',admin)).data.find(r=>String(r.id)===String(order));assert.equal(Number(row.balance_paise),0);
 });
 await t.test('search, organization, status, user and date filters; CSV tenant scoped',async()=>{
  const rows=await request('/ledger?search=Diesel&status=Invoiced',admin);assert.equal(rows.status,200);assert.ok(rows.data.some(r=>String(r.id)===String(order)));
  const filter=await request('/ledger?status=Invoiced&from=2020-01-01&to=2099-01-01&user='+rows.data[0].placed_by_id,admin);assert.equal(filter.status,200);
  const csv=await request('/ledger.csv?search=ORD-'+order,admin);assert.equal(csv.status,200);assert.match(csv.data,/Balance due/);assert.doesNotMatch(csv.data,/Meridian/);
 });
 await t.test('permission changes immediate on existing token; external member edit denied',async()=>{
  const r=await request('/team',admin);const existing=r.data[0];
  assert.equal((await request('/team/'+existing.id,other,'PATCH',{permissions:['RECORD_PAYMENT']})).status,404);
  assert.equal((await request('/team/'+existing.id,admin,'PATCH',{permissions:[]})).status,200);
  assert.equal((await request('/orders',member,'POST',{items:[{description:'x',quantity:1,unitPrice:5}]})).status,403);
  const a=await request('/team',admin,'POST',{name:'New User',email:'new@example.com',password:'TestPass123',permissions:['RECORD_PAYMENT']});assert.equal(a.status,201);newMember=a.data.id;
  assert.ok(newMember);
 });
 await t.test('notifications and audit logs scoped and simulated receipt recorded',async()=>{
  const n=await request('/notifications',admin);assert.equal(n.status,200);assert.ok(n.data.some(x=>x.event==='Order placed'&&x.status==='Simulated'&&x.receipt.entry[0].changes[0].value.statuses[0].status==='delivered'));
  assert.ok(n.data.some(x=>x.event==='Order approved'));assert.ok(n.data.some(x=>x.event==='Payment recorded'));
  assert.equal((await request('/notifications',other)).data.length,0);
  const a=await request('/audit',admin);assert.ok(a.data.some(x=>x.action==='Permissions updated'));assert.ok(a.data.some(x=>x.action==='Payment recorded'));
 });
});
