// View constants: hotspot metrics, navigation, severity and dependency status maps.
// Extracted verbatim from the prototype (docs/References/Ombuto Codebase Insight prototype,
// "Codebase Insight.dc.html"). See docs/Architecture/prototype-port.md.
export const METRICS=[
 {id:'cxc',label:'Churn × Complexity',val:f=>Math.sqrt(f.churn*f.cx/2928),fmt:f=>(f.churn*f.cx).toLocaleString(),lo:'low',hi:'high risk'},
 {id:'churn',label:'Churn',val:f=>f.churn/48,fmt:f=>f.churn+' commits',lo:'stable',hi:'frequent'},
 {id:'cx',label:'Complexity',val:f=>f.cx/61,fmt:f=>'cc '+f.cx,lo:'simple',hi:'complex'},
 {id:'age',label:'Code Age',val:f=>f.age/36,fmt:f=>f.age+' mo',lo:'new',hi:'old'},
 {id:'own',label:'Ownership',val:f=>(f.own-30)/65,fmt:f=>f.own+'% one author',lo:'shared',hi:'siloed'},{id:'bugs',label:'Bug Fixes',val:f=>f.bugs/14,fmt:f=>f.bugs+' fixes',lo:'few',hi:'bug-prone'}];
// Core Insights leads the sidebar, then Codebase (g 'b': Commit History, Files;
// CORNAV-003); number shortcuts follow NAV order.
// Analysis Pipeline stays last without a number shortcut; Ask retains Command J.
// Its group 'r' is not rendered as a sidebar group: the sidebar shows it in the
// Repository block, below Repository Settings (PIPE-009).
// Security (g 'x', epic 35): Security (epic 29) and External Service Calls. The
// sidebar shows it after Understand and before Share; in NAV both sit after the
// ⌘1–⌘9 range, so the number shortcuts don't change (EGRS-005).
export const NAV=[{id:'overview',label:'Overview',icon:'view-dashboard-outline',g:'c'},{id:'inventory',label:'Size & Inventory',icon:'format-list-numbered',g:'c'},{id:'hotspots',label:'Hotspots',icon:'fire',g:'c'},{id:'codemap',label:'Code Map',icon:'map-outline',g:'c'},{id:'history',label:'Commit History',icon:'source-commit',g:'b'},{id:'file',label:'Files',icon:'file-code-outline',g:'b'},{id:'architecture',label:'Architecture',icon:'graph-outline',g:'a'},{id:'complexity',label:'Complexity',icon:'chart-histogram',g:'a'},{id:'quality',label:'Code Quality',icon:'stethoscope',g:'a'},{id:'deps',label:'Dependencies',icon:'package-variant-closed',g:'a'},{id:'security',label:'Security',icon:'shield-alert-outline',g:'x'},{id:'external',label:'External Service Calls',icon:'earth-arrow-right',g:'x'},{id:'ask',label:'Ask the Codebase',icon:'chat-question-outline',g:'u'},{id:'diagrams',label:'Diagrams',icon:'shape-outline',g:'u'},{id:'report',label:'Share Report',icon:'export-variant',g:'s'},{id:'indexing',label:'Analysis Pipeline',icon:'pipe',g:'r'}].map((n,i)=>({...n,key:i<9?String(i+1):'',hint:i<9?'⌘'+(i+1):n.id==='ask'?'⌘J':''}));
export const SEV={critical:{tone:'red',fg:'var(--om-danger)',icon:'mdi-alert-octagon',rank:3,label:'CRITICAL'},warning:{tone:'yellow',fg:'var(--om-warning)',icon:'mdi-alert',rank:2,label:'WARNING'},info:{tone:'blue',fg:'var(--om-blue)',icon:'mdi-information-outline',rank:1,label:'INFO'}};
export const VSEV={critical:'critical',high:'warning',medium:'warning',low:'info'};
export const STAT={major:{tone:'orange',l:'Major behind',r:3},minor:{tone:'yellow',l:'Minor behind',r:2},patch:{tone:'blue',l:'Patch behind',r:1},current:{tone:'green',l:'Up to date',r:0},deprecated:{tone:'red',l:'Deprecated',r:4}};
