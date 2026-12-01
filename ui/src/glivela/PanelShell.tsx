import { useState, type ReactNode } from "react";
import { Compass, Server, UserRound, Layers, Activity, Settings2, Menu, X, RefreshCw, ShieldCheck, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
export type PanelPage = "nodes" | "accounts" | "routes" | "quality" | "diagnostics" | "settings";
const navigation = [
 { id:"nodes",label:"节点",icon:Server }, {id:"accounts",label:"账户与订阅",icon:UserRound},
 {id:"routes",label:"线路",icon:Layers}, {id:"quality",label:"质量与解锁",icon:ShieldCheck}, {id:"diagnostics",label:"诊断",icon:Activity},
 {id:"settings",label:"连接维护",icon:Settings2},
] as const;
export function PanelShell({page,onNavigate,subtitle,busy,onRefresh,standalone,children,actions,privacyMasked=false,onTogglePrivacy}: {page:PanelPage;onNavigate:(page:PanelPage)=>void;subtitle?:ReactNode;busy:boolean;onRefresh:()=>void;standalone:boolean;children:ReactNode;actions?:ReactNode;privacyMasked?:boolean;onTogglePrivacy?:()=>void}) {
 const [menu,setMenu]=useState(false);
 const privacyLabel = privacyMasked ? "显示节点名与隐私信息（当前已隐藏）" : "隐藏节点名与隐私信息（截图脱敏）";
 const privacyTitle = privacyMasked ? "隐私模式已开启：节点名与隐私信息已隐藏，点击恢复显示" : "点击隐藏节点名与其他隐私信息，方便截图分享";
 return <div className="gl-panel-host"><section data-app-workspace="vastora-official/glivela" data-standalone={standalone||undefined} data-page={page} data-privacy-masked={privacyMasked||undefined} className="glivela-control gl-workspace">
  <div className="gl-mobile-bar"><button className="gl-icon-button" aria-label={menu?"关闭导航":"打开导航"} aria-expanded={menu} aria-controls="glivela-navigation" onClick={()=>setMenu(!menu)}>{menu?<X/>:<Menu/>}</button><span>Glivela</span><div className="gl-mobile-actions">{onTogglePrivacy?<button type="button" className="gl-icon-button gl-privacy-toggle" data-active={privacyMasked||undefined} aria-pressed={privacyMasked} aria-label={privacyLabel} title={privacyTitle} onClick={onTogglePrivacy}>{privacyMasked?<EyeOff aria-hidden="true"/>:<Eye aria-hidden="true"/>}</button>:null}<button className="gl-icon-button" disabled={busy} aria-label="刷新状态" onClick={onRefresh}><RefreshCw className={busy?"gl-spinning":""}/></button></div></div>
  {menu?<button className="gl-nav-backdrop" aria-label="关闭导航" onClick={()=>setMenu(false)}/>:null}
  <aside className="gl-sidebar" data-open={menu}>
   <div className="gl-brand"><Compass aria-hidden="true"/><span>Glivela</span></div>
   <nav aria-label="Glivela 管理" id="glivela-navigation">{navigation.map(item=><button key={item.id} aria-current={page===item.id?"page":undefined} onClick={()=>{onNavigate(item.id);setMenu(false);}}><item.icon aria-hidden="true"/><span>{item.label}</span></button>)}</nav>
   <div className="gl-sidebar-foot">{standalone?"独立控制端":"由 Vastora 管理"}</div>
  </aside>
  <div className="gl-page">
   <header className="gl-page-header"><div><h1>{navigation.find(item=>item.id===page)?.label}</h1>{subtitle?<p>{subtitle}</p>:null}</div><div className="gl-page-actions">{actions}{onTogglePrivacy?<Button type="button" className="gl-privacy-toggle" data-active={privacyMasked||undefined} aria-pressed={privacyMasked} aria-label={privacyLabel} title={privacyTitle} variant="outline" onClick={onTogglePrivacy}>{privacyMasked?<EyeOff aria-hidden="true"/>:<Eye aria-hidden="true"/>}</Button>:null}<Button className={`gl-refresh ${page==="accounts"||page==="routes"?"gl-refresh-compact":""}`} aria-label="刷新状态" variant="outline" disabled={busy} onClick={onRefresh}><RefreshCw className={busy?"gl-spinning":""}/>{page==="accounts"||page==="routes"?null:"刷新状态"}</Button></div></header>
   {children}
  </div>
 </section></div>;
}
