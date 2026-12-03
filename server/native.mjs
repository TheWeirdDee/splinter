// Crew owns the process lifecycle. Only curated public cases are exposed through its dashboard proxy.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=join(dirname(fileURLToPath(import.meta.url)),'..');
process.env.SPLINTER_MODE='public';
process.env.HOST='127.0.0.1';
process.env.SPLINTER_DATA_DIR ||= join(root,'data');
if(process.env.KIROCREW_PORT) process.env.SPLINTER_PUBLIC_URL ||= `http://127.0.0.1:${process.env.KIROCREW_PORT}`;
const {createApp,shutdown,initializeStore}=await import('./index.mjs');
initializeStore();
const server=createApp();
server.listen(Number(process.env.PORT||8080),'127.0.0.1');
for(const signal of ['SIGTERM','SIGINT']) process.on(signal,async()=>{await shutdown();server.close(()=>process.exit(0));setTimeout(()=>process.exit(1),3000).unref();});
