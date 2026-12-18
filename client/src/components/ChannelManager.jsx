import { useEffect, useState, useRef } from "react";
import "./ChannelManager.css";

const platforms = [{key:"airbnb",name:"Airbnb",letter:"A"},{key:"booking_com",name:"Booking.com",letter:"B"}];
const formatTime = value => value ? new Intl.DateTimeFormat("en-KE",{timeZone:"Africa/Nairobi",dateStyle:"medium",timeStyle:"short"}).format(new Date(value))+" EAT" : "Never";
const formatStatus = row => !row ? "Not connected" : row.stale ? "Availability paused" : row.sync_status==="ok" ? "Synced" : row.sync_status==="error" ? "Sync error" : "Pending";

export default function ChannelManager({cottages,request}) {
  const [data,setData]=useState(null), [busy,setBusy]=useState(""), [error,setError]=useState(""), [notice,setNotice]=useState("");
  const [urls,setUrls]=useState({}), [exports,setExports]=useState({}), [filter,setFilter]=useState("");
  const mounted=useRef(false);
  const requestRef=useRef(request); requestRef.current=request;
  async function load(){
    try{const result=await requestRef.current("/channels");if(mounted.current){setData(result);setError("");}}
    catch(e){if(mounted.current)setError(e.message);}
  }
  useEffect(()=>{mounted.current=true;void load();const timer=setInterval(load,60000);return()=>{mounted.current=false;clearInterval(timer);};},[]);
  async function action(cottage,platform,kind){
    const key=cottage+":"+platform;
    setBusy(key);setError("");setNotice("");
    const path="/channels/"+encodeURIComponent(cottage)+"/"+platform;
    try{
      let result;
      if(kind==="save"){
        result=await requestRef.current(path,{method:"PUT",body:JSON.stringify({calendar_url:(urls[key]||"").trim()})});
        if(result.status==="ok")setUrls(old=>({...old,[key]:""}));
      }else if(kind==="sync") result=await requestRef.current(path+"/sync",{method:"POST"});
      else if(kind==="disconnect"){
        if(!window.confirm("Disconnect this calendar only after you close or manually block this listing on the provider. Imported dates will be removed from Ewalel availability. Continue?"))return;
        result=await requestRef.current(path,{method:"DELETE",body:JSON.stringify({confirm:true})});
      }else{
        if(kind==="rotate"&&!window.confirm("Replacing the export link invalidates the old URL. Update the provider calendar immediately. Continue?"))return;
        result=await requestRef.current(path+"/export",{method:"POST",body:JSON.stringify({rotate:kind==="rotate"})});
        setExports(old=>({...old,[key]:result.url}));setNotice("Calendar link ready. Paste it into the matching provider listing.");
      }
      if(kind==="save"||kind==="sync"){
        if(result.status==="ok")setNotice("Calendar synced successfully. "+result.events+" unavailable date range(s) read.");
        else setNotice(result.error||"Another sync may be running. Refresh shortly.");
      }
      if(kind==="disconnect")setNotice("Calendar disconnected. Verify availability manually.");
      await load();
    }catch(e){setError(e.message);}finally{setBusy("");}
  }
  const units=(cottages||[]).filter(c=>c.active==null||Number(c.active)===1);
  const connections=data?.connections||[];
  const blocks=data?.blocks||[];
  const conflicts=blocks.filter(b=>Number(b.conflict)===1);
  return <section className="ew-channel">
    <div className="ew-channel-heading"><div><h1>Channel Manager</h1><p>Connect each cottage to Airbnb and Booking.com using iCalendar.</p></div><button type="button" className="ew-ch-btn" disabled={!!busy} onClick={load}>Refresh</button></div>
    {error&&<div className="ew-ch-alert" role="alert">{error}</div>}
    {notice&&<div className="ew-ch-notice" role="status">{notice}</div>}
    {data&&<>
      <div className="ew-ch-stats">
        <article><span>Calendar connections</span><strong>{connections.length}</strong></article>
        <article><span>Synced &amp; current</span><strong>{connections.filter(c=>!c.stale&&c.sync_status==="ok").length}</strong></article>
        <article><span>Needs attention</span><strong>{connections.filter(c=>c.stale||c.sync_status!=="ok").length}</strong></article>
        <article><span>Possible direct conflicts</span><strong>{conflicts.length}</strong></article>
      </div>
      <p className="ew-ch-info">Ewalel checks imported dates every 15 minutes. Older or unreadable feeds may delay updates. Export links contain Ewalel bookings and maintenance only; connect the two provider calendars separately if both sell the same cottage. Never use iCal as a guarantee against simultaneous reservations.</p>
      {!units.length&&<p>No active cottages available.</p>}
      {units.map(cottage=><article className="ew-ch-cottage" key={cottage.id}>
        <header><h2>{cottage.name||cottage.id}</h2><span>{cottage.id}</span></header>
        <div className="ew-ch-grid">{platforms.map(p=>{
          const key=cottage.id+":"+p.key;
          const row=connections.find(x=>String(x.cottage_id)===String(cottage.id)&&x.platform===p.key);
          const exported=data.exports?.some(x=>String(x.cottage_id)===String(cottage.id)&&x.platform===p.key);
          return <div className="ew-ch-provider" key={key}>
            <div className="ew-ch-provider-title"><span className={"ew-ch-brand "+p.key}>{p.letter}</span><h3>{p.name}</h3><span className={"ew-ch-status "+(row&&!row.stale&&row.sync_status==="ok"?"good":row?"warn":"")}>{formatStatus(row)}</span></div>
            <p className="ew-ch-muted">Last successful sync: {formatTime(row?.last_success)}{row&&<> · {row.event_count} active range(s)</>}</p>
            <label>Import calendar URL<input type="url" autoComplete="off" spellCheck="false" placeholder={row?"Paste replacement URL":"Paste provider export link"} value={urls[key]||""} onChange={e=>setUrls(old=>({...old,[key]:e.target.value}))}/></label>
            <div className="ew-ch-actions"><button type="button" className="ew-ch-btn primary" disabled={!!busy||!(urls[key]||"").trim()} onClick={()=>action(cottage.id,p.key,"save")}>{busy===key?"Working…":row?"Replace & sync":"Connect & sync"}</button>
              <button type="button" className="ew-ch-btn" disabled={!!busy||!row} onClick={()=>action(cottage.id,p.key,"sync")}>Sync now</button>
              {row&&<button type="button" className="ew-ch-btn danger" disabled={!!busy} onClick={()=>action(cottage.id,p.key,"disconnect")}>Disconnect</button>}
            </div>
            <div className="ew-ch-export"><label>Ewalel export link{exports[key]&&<input readOnly value={exports[key]} onFocus={e=>e.target.select()}/>}</label>
              <div className="ew-ch-actions">
                <button type="button" className="ew-ch-btn" disabled={!!busy} onClick={()=>action(cottage.id,p.key,"export")}>{exported?"Show export link":"Generate export link"}</button>
                {exports[key]&&<button type="button" className="ew-ch-btn" onClick={async()=>{try{await navigator.clipboard.writeText(exports[key]);setNotice("Export link copied.");}catch{setError("Copy the selected link manually.");}}}>Copy link</button>}
                {exported&&<button type="button" className="ew-ch-btn" disabled={!!busy} onClick={()=>action(cottage.id,p.key,"rotate")}>Replace link</button>}
              </div>
            </div>
          </div>
        })}</div>
      </article>)}
      <article className="ew-ch-cottage"><header><h2>Imported availability</h2><select aria-label="Filter by cottage" value={filter} onChange={e=>setFilter(e.target.value)}><option value="">All cottages</option>{units.map(c=><option key={c.id} value={c.id}>{c.name||c.id}</option>)}</select></header>
        <p className="ew-ch-muted">Date ranges, not confirmed paid reservations. A possible conflict can also be an echoed calendar block; review it on the provider before taking action. Showing up to 1,000 active ranges.</p>
        <div className="ew-ch-scroll"><table><thead><tr><th>Cottage</th><th>Channel</th><th>From</th><th>Until (exclusive)</th><th>Availability</th></tr></thead><tbody>
        {blocks.filter(b=>!filter||String(b.cottage_id)===filter).map((b,i)=><tr key={i}><td>{units.find(c=>String(c.id)===String(b.cottage_id))?.name||b.cottage_id}</td><td>{platforms.find(x=>x.key===b.platform)?.name}</td><td>{b.start}</td><td>{b.end}</td><td><span className={"ew-ch-status "+(b.conflict?"warn":"")}>{b.conflict?"Review overlap":"Blocked"}</span></td></tr>)}
        {!blocks.some(b=>!filter||String(b.cottage_id)===filter)&&<tr><td colSpan={5}>No imported calendar dates.</td></tr>}
        </tbody></table></div>
      </article>
    </>}
    {!data&&!error&&<p>Loading calendar connections…</p>}
  </section>;
}
