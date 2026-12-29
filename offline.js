/* Cultivar Agro offline queue. IndexedDB is device-local, not encrypted; only use on trusted devices. */
(function(){
 const DB='cultivar-offline-v1', STORE='items';
 function database(){return new Promise((resolve,reject)=>{const q=indexedDB.open(DB,2);q.onupgradeneeded=()=>{const d=q.result;if(!d.objectStoreNames.contains(STORE))d.createObjectStore(STORE,{keyPath:'id'});if(!d.objectStoreNames.contains('snapshots'))d.createObjectStore('snapshots',{keyPath:'id'})};q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)})}
 async function run(mode,fn){const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,mode),store=tx.objectStore(STORE);let result;try{result=fn(store)}catch(e){db.close();reject(e);return}tx.oncomplete=()=>{db.close();resolve(result)};tx.onerror=()=>{db.close();reject(tx.error)};tx.onabort=()=>{db.close();reject(tx.error)}})}
 async function all(){const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readonly');const q=tx.objectStore(STORE).getAll();q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);tx.oncomplete=()=>db.close()})}
 async function enqueue(type,owner,payload,files=[]){const preserved=await Promise.all(Array.from(files,async f=>{if(f instanceof Blob)return {name:f.name||'foto.jpg',type:f.type||'image/jpeg',bytes:await f.arrayBuffer()};if(f?.bytes instanceof ArrayBuffer||f?.bytes instanceof Uint8Array)return {name:f.name||'foto.jpg',type:f.type||'image/jpeg',bytes:f.bytes};throw Error('Não foi possível preservar o conteúdo binário da foto.');}));const item={id:crypto.randomUUID(),type,owner,payload,files:preserved,created:new Date().toISOString()};await run('readwrite',store=>store.put(item));return item}
 async function cache(owner,type,data){const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction('snapshots','readwrite');tx.objectStore('snapshots').put({id:owner+':'+type,data});tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>{db.close();reject(tx.error)}})}
 async function cached(owner,type){const db=await database();return new Promise((resolve,reject)=>{const tx=db.transaction('snapshots','readonly');const q=tx.objectStore('snapshots').get(owner+':'+type);q.onsuccess=()=>resolve(q.result?.data||null);q.onerror=()=>reject(q.error);tx.oncomplete=()=>db.close()})}
 async function remove(id){await run('readwrite',store=>store.delete(id))}
 async function pending(owner){return (await all()).filter(x=>x.owner===owner)}
 let busy=false;
 async function sync(sb,owner){
  if(busy||!navigator.onLine||!sb||!owner)return {busy:true};
  busy=true;let sent=0,failed=[];
  try{
   const {data:{user},error:authError}=await sb.auth.getUser();if(authError||!user||user.id!==owner)throw Error('Entre novamente para sincronizar.');
   for(const item of (await pending(owner)).sort((a,b)=>({produtor:0,fazenda:1,visita:2,oportunidade:2,foto_pendente:3}[a.type]??4)-({produtor:0,fazenda:1,visita:2,oportunidade:2,foto_pendente:3}[b.type]??4))){
    try{
     if(item.type==='produtor'||item.type==='fazenda'){
      const table=item.type==='produtor'?'clientes':'fazendas';
      const {data:existing,error:lookupError}=await sb.from(table).select('id').eq('id',item.id).maybeSingle();
      if(lookupError)throw lookupError;
      if(!existing){const {error}=await sb.from(table).insert({...item.payload,id:item.id});if(error)throw error;}
     }else if(item.type==='oportunidade'){
      // Stable client-generated UUID ensures safe retries after an uncertain network response.
      const {data:existing,error:lookupError}=await sb.from('oportunidades').select('id').eq('id',item.id).maybeSingle();
      if(lookupError)throw Error('Consulta do registro no Supabase: '+(lookupError.message||String(lookupError)));
      if(!existing){const {error}=await sb.from('oportunidades').insert({...item.payload,id:item.id});if(error)throw Error('Gravação da oportunidade: '+(error.message||String(error)))}
     }else if(item.type==='foto_pendente'){
      const {visita_id,vendedor_id,descricao=''}=item.payload;
      if(!visita_id||!vendedor_id||item.files.length!==1)throw Error('Foto pendente incompleta.');
      const {data:visit,error:visitError}=await sb.from('visitas').select('id,vendedor_id').eq('id',visita_id).single();
      if(visitError||!visit||visit.vendedor_id!==vendedor_id)throw Error('Visita indisponível ou sem autorização.');
      const stored=item.files[0];
      let bytes;
      const mime=stored?.type||'image/jpeg';
      if(stored instanceof Blob)bytes=await stored.arrayBuffer();
      else if(stored?.bytes instanceof ArrayBuffer)bytes=stored.bytes;
      else if(ArrayBuffer.isView(stored?.bytes))bytes=new Uint8Array(stored.bytes.buffer,stored.bytes.byteOffset,stored.bytes.byteLength).slice().buffer;
      else if(stored instanceof ArrayBuffer)bytes=stored;
      else if(ArrayBuffer.isView(stored))bytes=new Uint8Array(stored.buffer,stored.byteOffset,stored.byteLength).slice().buffer;
      else throw Error('Foto pendente sem conteúdo binário recuperável. Registro preservado.');
      if(!bytes.byteLength||bytes.byteLength>10*1024*1024||!mime.startsWith('image/'))throw Error('Imagem pendente inválida: '+bytes.byteLength+' bytes. Registro preservado.');
      const {count,error:countError}=await sb.from('visitas_fotos').select('id',{count:'exact',head:true}).eq('visita_id',visita_id);
      if(countError)throw countError;
      const filename=stored?.name||'foto.jpg';
      const ext=(filename.split('.').pop()||'jpg').replace(/[^a-z0-9]/gi,'').slice(0,8)||'jpg';
      const path=vendedor_id+'/'+visita_id+'/'+item.id+'.'+ext;
      const {data:existing,error:lookupError}=await sb.from('visitas_fotos').select('id').eq('caminho_arquivo',path).maybeSingle();
      if(lookupError)throw lookupError;
      if(!existing){
       if(count>=12)throw Error('Limite de 12 fotos atingido; foto preservada na fila.');
       const {error:uploadError}=await sb.storage.from('fotos-visitas').upload(path,bytes,{contentType:mime,upsert:false});
       if(uploadError&&!/already exists|duplicate/i.test(uploadError.message||''))throw Error('Storage: '+(uploadError.message||String(uploadError))+' ('+bytes.byteLength+' bytes; status '+(uploadError.statusCode||uploadError.status||'não informado')+'). Registro preservado.');
       const {error:insertError}=await sb.from('visitas_fotos').insert({visita_id,vendedor_id,caminho_arquivo:path,descricao:String(descricao||'').slice(0,500)});
       if(insertError)throw insertError;
      }
     }else if(item.type==='visita'){
      const {data:existing,error:lookupError}=await sb.from('visitas').select('id').eq('id',item.id).maybeSingle();
      if(lookupError)throw lookupError;
      if(!existing){const {descricoes_fotos,anexo_tecnico,...dadosVisita}=item.payload;const {error}=await sb.from('visitas').insert({...dadosVisita,id:item.id});if(error)throw Error('Gravação da visita: '+(error.message||String(error)))}
      for(let n=0;n<item.files.length-(item.payload.anexo_tecnico?1:0);n++){
       const file=item.files[n];
       const filename=typeof file?.name==='string'?file.name:'foto.jpg';
       const ext=(filename.split('.').pop()||'jpg').replace(/[^a-z0-9]/gi,'').slice(0,8)||'jpg';
       // Safari may restore a File from IndexedDB as a Blob without its File metadata.
       // Supabase Storage needs actual binary content, not a metadata-only object.
       let bytes;
       if(file instanceof Blob)bytes=new Uint8Array(await file.arrayBuffer());
       else if(file?.bytes instanceof ArrayBuffer)bytes=new Uint8Array(file.bytes);
       else if(file?.bytes instanceof Uint8Array)bytes=file.bytes;
       else if(file instanceof ArrayBuffer)bytes=new Uint8Array(file);
       else if(file instanceof Uint8Array)bytes=file;
       else throw Error('Foto '+(n+1)+' sem conteúdo binário recuperável no navegador. Registro preservado; não apague os dados do Safari.');
       if(!bytes.byteLength)throw Error('Foto '+(n+1)+' está vazia no armazenamento local. Registro preservado; não apague os dados do Safari.');
       const responsavel=item.payload.vendedor_id;
       if(!responsavel)throw Error('Visita sem vendedor responsável.');
       const path=responsavel+'/'+item.id+'/'+item.id+'-'+n+'.'+ext;
       const {data:meta,error:metaErr}=await sb.from('visitas_fotos').select('id').eq('caminho_arquivo',path).maybeSingle();
       if(metaErr)throw Error('Consulta do registro da foto '+(n+1)+': '+(metaErr.message||String(metaErr)));
       if(!meta){
        const {error:uploadErr}=await sb.storage.from('fotos-visitas').upload(path,bytes,{contentType:file?.type||'image/jpeg',upsert:false});
        if(uploadErr&&!/already exists|duplicate/i.test(uploadErr.message||''))throw Error('Envio da foto '+(n+1)+' ao Storage: '+(uploadErr.message||String(uploadErr)));
        const {error:insertErr}=await sb.from('visitas_fotos').insert({visita_id:item.id,vendedor_id:item.payload.vendedor_id,caminho_arquivo:path,descricao:String(item.payload.descricoes_fotos?.[n]||'').slice(0,500)});
        if(insertErr)throw Error('Cadastro da foto '+(n+1)+' no Supabase: '+(insertErr.message||String(insertErr)));
       }
      }
      if(item.payload.anexo_tecnico){
       const f=item.files[item.files.length-1],mime=f.type;
       const ext={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[mime];
       if(!ext||!f.bytes?.byteLength||f.bytes.byteLength>10485760)throw Error('Anexo técnico inválido; registro preservado.');
       const path=item.payload.vendedor_id+'/'+item.id+'/recomendacao.'+ext;
       const {error:up}=await sb.storage.from('fotos-visitas').upload(path,f.bytes,{contentType:mime,upsert:false});
       if(up&&!/already exists|duplicate/i.test(up.message||''))throw up;
       const {error:meta}=await sb.from('visitas').update({recomendacao_anexo_caminho:path,recomendacao_anexo_nome:f.name}).eq('id',item.id).select('id').single();
       if(meta)throw meta;
      }
     }else throw Error('Tipo de registro desconhecido.');
     await remove(item.id);sent++;
    }catch(e){failed.push({id:item.id,error:e.message||String(e)})}
   }
   return {sent,failed};
  }finally{busy=false}
 }
 window.CultivarOffline={enqueue,pending,sync,cache,cached};
})();
