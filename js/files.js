// Private bucket files need short-lived authorized download URLs. Never change
// persisted metadata or make buckets public just to render an attachment link.
export async function resolveFileUrls(client, rows) {
  return Promise.all((rows||[]).map(async row=>{
    if(!row.storage_path)return {...row,storage_url:'#',download_unavailable:true};
    const bucket=String(row.storage_url||'').includes('/task-files/')?'task-files':'project-files';
    try {
      const {data,error}=await client.storage.from(bucket).createSignedUrl(row.storage_path,300);
      if(error || !data?.signedUrl)throw new Error('Unavailable');
      return {...row,storage_url:data.signedUrl,download_unavailable:false};
    } catch { return {...row,storage_url:'#',download_unavailable:true}; }
  }));
}
