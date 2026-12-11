import {chromium} from 'playwright-core';
import chromiumBinary from '@sparticuz/chromium';
import {openDatabase,seed} from '../server/db.js';
import {createApp} from '../server/app.js';
import fs from 'node:fs/promises';
const db=await openDatabase({memory:true});await seed(db);
const server=createApp(db,{secret:'browser-test-secret-long-enough-1234567'}).listen(0);await new Promise(r=>server.on('listening',r));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||await chromiumBinary.executablePath(),headless:true,args:[...chromiumBinary.args,'--no-sandbox','--disable-dev-shm-usage']});
const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1});
page.on('pageerror',e=>console.error('Browser error:',e.message));
const out=process.env.DEMO_DIR||'/tmp/fuelon-frames';await fs.mkdir(out,{recursive:true});
const base='http://127.0.0.1:'+server.address().port;
let n=0;
async function capture(caption){
 await page.evaluate(text=>{document.getElementById('demo-caption')?.remove();const el=document.createElement('div');el.id='demo-caption';el.textContent=text;Object.assign(el.style,{position:'fixed',bottom:'15px',left:'50%',transform:'translateX(-50%)',width:'86%',padding:'14px 24px',borderRadius:'10px',background:'#102b37f5',color:'white',font:'600 21px system-ui',textAlign:'center',boxShadow:'0 4px 20px #0003',zIndex:9999,pointerEvents:'none'});document.body.append(el)},caption);
 await page.screenshot({path:out+'/'+String(++n).padStart(2,'0')+'.png'});
 await page.evaluate(()=>document.getElementById('demo-caption')?.remove());
}
const login=async(label)=>{await page.getByRole('button',{name:label,exact:true}).click();await page.getByRole('button',{name:'Sign in',exact:true}).click();await page.getByRole('heading',{name:'Reconciliation overview'}).waitFor();await page.waitForTimeout(450)};
const signout=async()=>{await page.getByRole('button',{name:'Sign out'}).click();await page.getByRole('heading',{name:'Welcome back'}).waitFor()};
const click=async(text)=>{await page.getByRole('button',{name:text,exact:true}).click();await page.waitForTimeout(250)};
const screenshot=async(text)=>{await page.waitForTimeout(300);await capture(text)};
try{
 await page.goto(base);await page.getByRole('heading',{name:'Welcome back'}).waitFor();
 await capture('FuelON Bharat • Multi-tenant B2B Order & Payment Reconciliation Portal');
 await login('Platform admin');
 await screenshot('Platform Admin: global reconciliation across all customer organizations');
 await click('Organizations');await screenshot('Platform Admin creates customer organizations and assigns their administrators');
 await click('New organization');
 await page.getByLabel('Organization name').fill('Demo Fleet Services');await page.getByLabel('Customer admin name').fill('Demo Admin');await page.getByLabel('Email',{exact:true}).fill('demo@fleet.example');await page.getByLabel('Temporary password').fill('DemoFleet123!');await click('Save');await page.getByText('Demo Fleet Services',{exact:true}).waitFor();
 await screenshot('Organization and its Customer Admin are created in one transaction');
 await signout();await login('Customer admin');await click('Team & permissions');await click('Edit access');
 await screenshot('Customer Admin controls granular permissions for members of their own organization');
 await click('Save');await page.getByRole('dialog').waitFor({state:'hidden'});await signout();await login('Team member');
 await click('New order');await page.getByLabel('Description').fill('Diesel — fleet delivery');await page.getByLabel('Quantity').fill('10');await page.getByLabel('Unit price').fill('100');await click('Add line item');await page.getByLabel('Description').last().fill('Service charge');await page.getByLabel('Quantity').last().fill('1');await page.getByLabel('Unit price').last().fill('100');await screenshot('Team Member: granted permission to place an itemized order for ₹1,100');
 await click('Place order');await page.getByRole('dialog').waitFor({state:'hidden'});await page.getByText('ORD-7',{exact:true}).waitFor();
 await page.getByRole('button',{name:'View order 7'}).click();await page.getByRole('heading',{name:'Order details'}).waitFor();await screenshot('Order recorded as Pending; the member cannot approve it without permission');
 await click('Close');await signout();await login('Customer admin');
 await page.getByRole('button',{name:'View order 7'}).click();await page.getByRole('heading',{name:'Order details'}).waitFor();await click('Approve order');await page.getByRole('button',{name:'Generate invoice'}).waitFor();await screenshot('Customer Admin approves the pending order');
 await click('Generate invoice');await page.getByRole('button',{name:'Approve invoice'}).waitFor();await screenshot('Approved order generates an itemized invoice draft');
 await click('Approve invoice');await page.getByRole('button',{name:'Record payment'}).waitFor();await click('Record payment');
 await page.getByLabel('Payment mode').selectOption('UPI');await page.getByLabel('Reference / UTR').fill('DEMO-UTR-2026');await page.getByLabel('Amount (₹)').fill('600');await screenshot('Manual payment: UPI, reference, date and amount; no payment gateway required');
 await click('Record payment');await page.getByText('DEMO-UTR-2026',{exact:true}).waitFor();await screenshot('Partial reconciliation: ₹1,100 invoiced − ₹600 paid = ₹500 balance due');
 await click('Close');await page.getByPlaceholder('Search order, item or name').fill('ORD-7');await page.getByText('1 record',{exact:false}).waitFor();await screenshot('Search and filter the tenant ledger; CSV exports the filtered reconciliation');
 const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Export CSV'}).click()]);await download.saveAs(out+'/sample-export.csv');
 await click('Notifications');await page.getByText('Payment recorded',{exact:true}).first().waitFor();await screenshot('WhatsApp webhook simulator: formatted order, approval and payment messages, with status');
 await click('Activity log');await page.getByText('Payment recorded',{exact:true}).first().waitFor();await screenshot('Bonus: activity log captures permission changes, orders and payment entries');
 console.log('Browser workflow verified, '+n+' demo frames captured');
}finally{await browser.close();await new Promise(r=>server.close(r));await db.close()}
