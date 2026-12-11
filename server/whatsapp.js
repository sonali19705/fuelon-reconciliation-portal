import { randomUUID } from 'node:crypto';

// Simulated WhatsApp Cloud API adapter. No actual messages are sent.
// The deterministic status and provider receipt emulate webhook delivery.
export async function simulateWhatsApp({organizationId,event,text}){
  const request={messaging_product:'whatsapp',recipient_type:'individual',to:'test-org-'+organizationId,type:'text',text:{body:text}};
  const receipt={object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{statuses:[{id:'wamid.sim-'+randomUUID(),status:'delivered'}]}}]}]};
  return {request,receipt,event,status:'Simulated'};
}
