const APP_KEY='my-reading-library-v1';
let books=[]; let publishers=[]; let formats=[]; let genres=[]; let currentView='dashboard'; let sortKey='addedAt'; let sortDir='desc'; let charts={}; let editingId=null; let importFiles=[]; let storagePersistence='unknown'; let loadFailed=false; let searchTimer=null; let tombstones=[]; let masterDeleted=[]; let mastersUpdatedAt=''; let syncMeta={version:0,dirty:false}; let syncReady=false; let syncTimer=null; let syncing=false;

const canonicalHeaders=[
 ['ID','id'],['表紙','cover'],['タイトル','title'],['作者','author'],['翻訳者','translator'],['翻訳区分','translationType'],['フォーマットID','formatId'],['出版社ID','publisherId'],['出版社','publisher'],['フォーマット','format'],['ジャンルID','genreId'],['ジャンル','genre'],['再読回数','repetition'],['状態ID','statusId'],['状態','status'],['メモ','memo'],['感想・考え','think'],['評価','rating'],['ページ数','pages'],['タグ','tags'],['追加日','addedAt']
];
const aliases={id:['id','ID','番号','No','no'],cover:['cover','表紙','表紙URL','cover_url'],title:['title','タイトル','書名','本のタイトル'],author:['author','作者','著者'],translator:['translator','翻訳者','訳者'],translationType:['translationType','翻訳区分','翻訳種別','translate'],formatId:['formatId','フォーマットID','format_id'],publisherId:['publisherId','出版社ID','publisher_id'],publisher:['publisher','出版社'],format:['format','フォーマット','形式'],genreId:['genreId','ジャンルID','genre_id','g_id'],genre:['genre','ジャンル'],repetition:['repetition','再読回数','読み返し回数'],statusId:['statusId','状態ID','status_id'],status:['status','状態','読書状態'],memo:['memo','メモ','読書メモ'],think:['think','感想','感想・考え','考え'],rating:['rating','評価','星','★'],pages:['pages','ページ数','頁数'],tags:['tags','タグ'],addedAt:['addedAt','追加日','登録日']};
const STATUS_READ=['既読','読了','読み終わり','完読'];
const STATUS_NOW=['読み中','読書中','進行中'];
const STATUS_STACK=['積読中','未読','積読'];
function esc(s){return String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}
function text(s){return String(s??'').trim()}
function n(v){const x=Number(String(v).replace(/,/g,''));return Number.isFinite(x)?x:0}
function isoNow(){return new Date().toISOString()}
function splitNames(value){return [...new Set(String(value??'').split(/[,、，]/).map(text).filter(Boolean))]}
function authorCounts(){const counts=new Map();books.forEach(b=>{const names=splitNames(b.author);if(!names.length)names.push('未登録');names.forEach(name=>counts.set(name,(counts.get(name)||0)+1))});return [...counts].map(([label,value])=>({label,value})).sort((a,b)=>b.value-a.value).slice(0,12)}
function masterId(prefix,items,name=''){return name?deterministicId('master:'+prefix+':'+text(name).toLowerCase()):crypto.randomUUID()}
function masterOptions(items,currentId,currentName,emptyLabel){
  const selectedId=text(currentId);
  const selectedName=text(currentName);
  const hasCurrent=selectedId&&items.some(x=>String(x.id)===selectedId)||selectedName&&items.some(x=>x.name===selectedName);
  return `<option value="">${emptyLabel}</option>${!hasCurrent&&selectedName?`<option value="__legacy__" selected>${esc(selectedName)}（既存）</option>`:''}${items.map(x=>`<option value="${esc(x.id)}" ${(String(x.id)===selectedId||(!selectedId&&x.name===selectedName))?'selected':''}>${esc(x.name)}</option>`).join('')}`;
}
function findMaster(items,id,name){return items.find(x=>String(x.id)===String(id))||items.find(x=>x.name===text(name))}
async function saveMasters(){if(loadFailed)throw new Error('初期読み込みに失敗しているため保存を中止しました');const r=await putDB('masters',{publishers,formats,genres,deleted:masterDeleted,updatedAt:mastersUpdatedAt});markDirty();return r}
function masterConfig(kind){return {publisher:{label:'出版社',prefix:'pub',items:publishers,field:'publisher',idField:'publisherId'},format:{label:'フォーマット',prefix:'fmt',items:formats,field:'format',idField:'formatId'},genre:{label:'ジャンル',prefix:'gen',items:genres,field:'genre',idField:'genreId'}}[kind]}
function addMaster(kind){const config=masterConfig(kind);const value=text(prompt(`${config.label}名を入力してください`));if(!value)return;const items=config.items;if(items.some(x=>x.name===value)){toast('同じ名前が登録されています');return}const item={id:masterId(config.prefix,items,value),name:value,updatedAt:isoNow()};items.push(item);masterDeleted=masterDeleted.filter(d=>!(d.kind===kind&&text(d.name).toLowerCase()===value.toLowerCase()));mastersUpdatedAt=isoNow();saveMasters().then(()=>{const select=document.getElementById(`f${kind[0].toUpperCase()}${kind.slice(1)}`);if(select){select.insertAdjacentHTML('beforeend',`<option value="${esc(item.id)}">${esc(item.name)}</option>`);select.value=item.id}else renderManage();toast(`${config.label}を登録しました`)}).catch(e=>toast(`登録に失敗しました：${e.message}`))}
function removeMaster(kind,id){const config=masterConfig(kind);const item=config.items.find(x=>String(x.id)===String(id));if(!item)return;if(books.some(b=>String(b[config.idField])===String(id))){toast('本で使用中のため削除できません');return}if(!confirm(`「${item.name}」を削除しますか？`))return;if(kind==='publisher')publishers=publishers.filter(x=>String(x.id)!==String(id));else if(kind==='format')formats=formats.filter(x=>String(x.id)!==String(id));else genres=genres.filter(x=>String(x.id)!==String(id));masterDeleted.push({kind,name:item.name,deletedAt:isoNow()});mastersUpdatedAt=isoNow();saveMasters().then(renderManage).catch(e=>{console.error(e);toast('削除の保存に失敗しました：'+e.message);renderManage()})}
// 状態は status（表示文言）が正。statusId は status が空の旧データ用の補助で、
// 両方が食い違うときに二重に数えないよう、分類はどちらか一方だけで決める。
function statusKind(b){
  const status=text(b?.status);
  if(status)return STATUS_READ.includes(status)?'read':STATUS_NOW.includes(status)?'now':STATUS_STACK.includes(status)?'stack':'other';
  const id=text(b?.statusId);
  return id==='kdk'?'read':id==='now'?'now':(id==='stk'||id==='stack')?'stack':'other';
}
function statusIdFor(status){const kind=statusKind({status});return kind==='read'?'kdk':kind==='now'?'now':kind==='stack'?'stk':''}
function isRead(b){return statusKind(b)==='read'}
function isNow(b){return statusKind(b)==='now'}
function isStack(b){return statusKind(b)==='stack'}
function statusClass(b){const kind=statusKind(b);return kind==='other'?'':kind}
function displayStatus(b){return text(b?.status)|| ({read:'既読',now:'読み中',stack:'積読中'}[statusKind(b)]||'')}
function initials(title){return text(title).slice(0,2)||'本'}
function coverHTML(b,cls=''){return b.cover?`<img class="${cls}" src="${esc(b.cover)}" alt="">`:`<div class="placeholder">${esc(initials(b.title))}</div>`}
function filteredBooks(extra={}){
  const q=text(document.getElementById('globalSearch')?.value).toLowerCase();
  return books.filter(b=>{
    if(q){const hay=[b.title,b.author,b.translator,b.publisher,b.genre,b.format,b.memo,b.think,b.tags].join(' ').toLowerCase(); if(!hay.includes(q)) return false}
    if(extra.status && extra.status!=='all' && displayStatus(b)!==extra.status) return false;
    if(extra.genre && extra.genre!=='all' && !splitNames(b.genre).includes(extra.genre)) return false;
    if(extra.publisher && extra.publisher!=='all' && b.publisher!==extra.publisher) return false;
    return true;
  })
}
function sortBooks(arr,key=sortKey,dir=sortDir){return [...arr].sort((a,b)=>{let av=a[key],bv=b[key];if(key==='addedAt'){av=text(av)||text(a.id);bv=text(bv)||text(b.id)}if(['repetition','rating','pages'].includes(key)||(key==='id'&&av!==''&&bv!==''&&Number.isFinite(Number(av))&&Number.isFinite(Number(bv))))return (n(av)-n(bv))*dir;return text(av).localeCompare(text(bv),'ja')*dir})}
function setView(v){currentView=v; document.querySelectorAll('.navbtn').forEach(x=>x.classList.toggle('active',x.dataset.view===v)); document.querySelectorAll('.view').forEach(x=>x.classList.toggle('active',x.id==='view-'+v)); renderAll()}
function memoCharacterCount(book){return Array.from(`${book.memo||''}${book.think||''}`).length}
function statCounts(){const total=books.length,read=books.filter(isRead).length,now=books.filter(isNow).length,stack=books.filter(isStack).length,memo=books.filter(b=>text(b.memo)||text(b.think)).length,memoChars=books.reduce((sum,b)=>sum+memoCharacterCount(b),0),repeats=books.filter(b=>n(b.repetition)>1).length,pages=books.reduce((sum,b)=>sum+n(b.pages),0);return {total,read,now,stack,memo,memoChars,repeats,pages}}
function header(title,kicker,sub,action=''){return `<div class="pagehead"><div><div class="eyebrow">${kicker}</div><div class="title">${title}</div><div class="subtitle">${sub}</div></div><div>${action}</div></div>`}
function renderDashboard(){const c=statCounts(); const genres=topCounts(books.flatMap(b=>splitNames(b.genre).length?splitNames(b.genre):['未分類'])).slice(0,8); const recent=[...books].sort((a,b)=>n(b.id)-n(a.id)).slice(0,6); const memos=books.filter(b=>text(b.memo)||text(b.think)).slice().sort((a,b)=>n(b.id)-n(a.id)).slice(0,5); document.getElementById('view-dashboard').innerHTML=`
${header('読書メモ','bookcollection','いまの本棚','<button class="btn primary" onclick="openBookEditor()">＋ 本を追加</button>')}
<div class="hero"><div class="hero-row"><div><div class="eyebrow">YOUR LIBRARY</div><div class="title">${c.total}冊の読書ログ</div><div class="subtitle">いっぱい読んだね！！えらい！</div></div><div class="hero-stat"><b>${c.read}</b>既読</div></div></div>
<div class="cards"><div class="kpi"><div class="label">全冊数</div><div class="value">${c.total}</div><div class="hint">本棚に登録</div></div><div class="kpi"><div class="label">既読</div><div class="value">${c.read}</div><div class="hint">${c.total?Math.round(c.read/c.total*100):0}%</div></div><div class="kpi"><div class="label">読み中</div><div class="value">${c.now}</div><div class="hint">いま進行中</div></div><div class="kpi"><div class="label">積読</div><div class="value">${c.stack}</div><div class="hint">未読ストック</div></div><div class="kpi"><div class="label">メモあり</div><div class="value">${c.memo}</div><div class="hint">ちゃんと見返せバカ</div></div><div class="kpi"><div class="label">メモ総文字数</div><div class="value">${c.memoChars.toLocaleString('ja-JP')}</div><div class="hint">メモ・感想の合計</div></div><div class="kpi"><div class="label">総ページ数</div><div class="value">${c.pages.toLocaleString('ja-JP')}</div><div class="hint">ページ数登録分</div></div><div class="kpi"><div class="label">再読あり</div><div class="value">${c.repeats}</div><div class="hint">2回以上</div></div></div>
<div class="chartgrid"><div class="panel"><h3>状態の内訳</h3><div class="chartbox"><canvas id="chartStatus"></canvas></div></div><div class="panel"><h3>ジャンル</h3><div class="chartbox"><canvas id="chartGenre"></canvas></div></div></div>
<div class="two section"><div class="panel"><h3>最近追加した本</h3><div class="memo-list">${recent.map(b=>miniRow(b)).join('')||'<div class="empty">まだ本がありません</div>'}</div></div><div class="panel"><h3>メモがある本</h3><div class="memo-list">${memos.map(b=>miniRow(b,true)).join('')||'<div class="empty">メモはまだありません</div>'}</div></div></div>`; renderChartsDashboard()}
function miniRow(b,showMemo=false){const body=showMemo?(text(b.memo)||text(b.think)):`${esc(b.author||'作者不明')} ・ ${esc(displayStatus(b)||'状態未設定')}`;return `<div class="memo-row" tabindex="0" role="button" data-book-id="${esc(b.id)}" onclick="openBookEditor(decodeURIComponent('${idArg(b.id)}'))"><div class="cover">${coverHTML(b)}</div><div><b>${esc(b.title||'無題')}</b><p>${esc(body)}</p></div></div>`}
function topCounts(arr){const m=new Map();arr.forEach(v=>m.set(v,(m.get(v)||0)+1));return [...m.entries()].sort((a,b)=>b[1]-a[1]).map(([label,value])=>({label,value}))}
function chartDestroy(k){if(charts[k]){charts[k].destroy();delete charts[k]}}
function renderChartsDashboard(){const status=[['既読',books.filter(isRead).length],['読み中',books.filter(isNow).length],['積読',books.filter(isStack).length],['その他',books.filter(b=>!isRead(b)&&!isNow(b)&&!isStack(b)).length]]; const genre=topCounts(books.flatMap(b=>splitNames(b.genre).length?splitNames(b.genre):['未分類'])).slice(0,8); chartDestroy('status');chartDestroy('genre'); const c1=document.getElementById('chartStatus');const c2=document.getElementById('chartGenre'); if(!c1||!c2||!window.Chart)return; charts.status=new Chart(c1,{type:'doughnut',data:{labels:status.map(x=>x[0]),datasets:[{data:status.map(x=>x[1])}]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{position:'bottom'}}}}); charts.genre=new Chart(c2,{type:'bar',data:{labels:genre.map(x=>x.label),datasets:[{label:'冊数',data:genre.map(x=>x.value)}]},options:{responsive:true,maintainAspectRatio:false,indexAxis:'y',plugins:{legend:{display:false}},scales:{x:{beginAtZero:true,ticks:{precision:0}}}}})}
function bookCard(b){const st=displayStatus(b);return `<article class="book-card" tabindex="0" role="button" data-book-id="${esc(b.id)}" onclick="openBookEditor(decodeURIComponent('${idArg(b.id)}'))"><div class="cover">${coverHTML(b)}</div><div class="card-body"><div class="card-title">${esc(b.title||'無題')}</div><div class="card-author">${esc(b.author||'作者未登録')}</div><div class="badges">${st?`<span class="badge ${statusClass(b)}">${esc(st)}</span>`:''}${n(b.repetition)>1?`<span class="badge">再読 ${n(b.repetition)}</span>`:''}${n(b.rating)?`<span class="badge">★ ${esc(b.rating)}</span>`:''}${n(b.pages)?`<span class="badge">${n(b.pages).toLocaleString('ja-JP')}p</span>`:''}</div></div></article>`}
function unique(k){const values=k==='genre'?genres.map(x=>x.name):k==='status'?books.map(displayStatus):books.flatMap(b=>k==='author'?splitNames(b[k]):[text(b[k])]);return [...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ja'))}
function renderList(){const data=sortBooks(filteredBooks(),sortKey,sortDir);document.getElementById('view-list').innerHTML=`${header('本のリスト','LIBRARY','表形式で細かく見る・並べ替える。','<button class="btn" onclick="printListPDF()">一覧をPDF化</button> <button class="btn primary" onclick="openBookEditor()">＋ 本を追加</button>')}<div class="tablewrap"><table class="table"><thead><tr><th>表紙</th>${[['title','タイトル'],['author','作者'],['translator','翻訳者'],['publisher','出版社'],['format','形式'],['genre','ジャンル'],['repetition','再読'],['rating','評価'],['pages','ページ数'],['status','状態']].map(([k,l])=>`<th class="sortable" onclick="toggleSort('${k}')">${l} ${sortKey===k?(sortDir===1?'↑':'↓'):''}</th>`).join('')}</tr></thead><tbody>${data.map(b=>`<tr tabindex="0" data-book-id="${esc(b.id)}" onclick="openBookEditor(decodeURIComponent('${idArg(b.id)}'))"><td><div style="width:36px;height:50px;border-radius:6px;overflow:hidden;background:#eef1f6">${coverHTML(b)}</div></td><td><b>${esc(b.title)}</b><div class="muted">#${esc(b.id)}</div></td><td>${esc(b.author)}</td><td>${esc(b.translator)}</td><td>${esc(b.publisher)}</td><td>${esc(b.format)}</td><td>${esc(b.genre)}</td><td>${n(b.repetition)||0}</td><td>${n(b.rating)?'★ '+esc(b.rating):''}</td><td>${n(b.pages)?n(b.pages).toLocaleString('ja-JP'):''}</td><td>${esc(displayStatus(b))}</td></tr>`).join('')||'<tr><td colspan="11" class="empty">本がありません。</td></tr>'}</tbody></table></div>`}
function printListPDF(){const data=sortBooks(filteredBooks(),sortKey,sortDir);const w=window.open('','_blank');if(!w){toast('ポップアップを許可してください');return}const rows=data.map(b=>`<tr><td>${esc(b.id)}</td><td>${esc(b.title)}</td><td>${esc(b.author)}</td><td>${esc(b.translator)}</td><td>${esc(b.publisher)}</td><td>${esc(b.format)}</td><td>${esc(b.genre)}</td><td>${n(b.repetition)||0}</td><td>${esc(displayStatus(b))}</td></tr>`).join('');w.document.write(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>読書メモ 本のリスト</title><style>@page{size:A4 landscape;margin:12mm}body{font-family:Arial,"Noto Sans JP",sans-serif;color:#222;font-size:10px}h1{font-size:20px;margin:0 0 4px}p{color:#666;margin:0 0 14px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ccd1d8;padding:5px 6px;text-align:left;vertical-align:top}th{background:#eef1f4;font-weight:700}tr{break-inside:avoid}@media print{.no-print{display:none}}</style></head><body><h1>読書メモ 本のリスト</h1><p>${new Date().toLocaleString('ja-JP')} ・ ${data.length}冊</p><table><thead><tr><th>ID</th><th>タイトル</th><th>作者</th><th>翻訳者</th><th>出版社</th><th>形式</th><th>ジャンル</th><th>再読</th><th>状態</th></tr></thead><tbody>${rows||'<tr><td colspan="11">本がありません。</td></tr>'}</tbody></table><script>window.onload=()=>{window.focus();window.print()}<\/script></body></html>`);w.document.close()}
function toggleSort(k){if(sortKey===k)sortDir*=-1;else{sortKey=k;sortDir=1}renderList()}
function renderInsights(){const repeat=topCounts(books.map(b=>String(n(b.repetition)||0))).sort((a,b)=>n(a.label)-n(b.label)); const pubs=topCounts(books.map(b=>b.publisher||'未登録')).slice(0,12); const authors=authorCounts(); document.getElementById('view-insights').innerHTML=`${header('読書分析','INSIGHTS','ジャンル、出版社、作者、再読回数をまとめて見る。')}<div class="three"><div class="panel"><h3>再読回数</h3><div class="chartbox"><canvas id="chartRepeat"></canvas></div></div><div class="panel"><h3>出版社</h3><div class="chartbox"><canvas id="chartPublisher"></canvas></div></div><div class="panel"><h3>作者</h3><div class="chartbox"><canvas id="chartAuthor"></canvas></div></div></div>`; renderInsightCharts(repeat,pubs,authors)}
function renderInsightCharts(repeat,pubs,authors){['repeat','publisher','author'].forEach(chartDestroy); if(!window.Chart)return; const makeBar=(id,data,indexAxis='x',label='冊数')=>{const el=document.getElementById(id);if(!el)return; charts[id]=new Chart(el,{type:'bar',data:{labels:data.map(x=>x.label),datasets:[{label,data:data.map(x=>x.value)}]},options:{responsive:true,maintainAspectRatio:false,indexAxis,plugins:{legend:{display:false}},scales:{x:{beginAtZero:true,ticks:{precision:0,maxRotation:45,minRotation:0}},y:{beginAtZero:true,ticks:{precision:0}}}}})}; makeBar('chartRepeat',repeat);makeBar('chartPublisher',pubs,'y');makeBar('chartAuthor',authors,'y')}
function renderNotes(){const memos=filteredBooks().filter(b=>text(b.memo)||text(b.think));const chars=books.reduce((sum,b)=>sum+memoCharacterCount(b),0);document.getElementById('view-notes').innerHTML=`${header('メモを見る','NOTES','書いたことを、本ごとに振り返る。','<button class="btn" onclick="document.getElementById(\'globalSearch\').focus()">⌕ 検索する</button>')}<div class="panel"><div class="smallnote" style="margin-bottom:10px">メモあり ${memos.length}冊 ・ メモ総文字数 ${chars.toLocaleString('ja-JP')}文字</div><div class="memo-list">${sortBooks(memos,'id',-1).map(b=>miniRow(b,true)).join('')||'<div class="empty">まだメモがありません。</div>'}</div></div>`}
async function clearAllData(){
  if(!confirm('本棚の本・メモ・表紙データをすべて削除します。同期先の他端末からも消えます。続けますか？'))return;
  if(!confirm('この操作は元に戻せません。本当に完全削除しますか？'))return;
  const now=isoNow();
  for(const b of books){if(!tombstones.some(t=>String(t.id)===String(b.id)))tombstones.push({id:String(b.id),deletedAt:now,updatedAt:now})}
  for(const [kind,items] of [['publisher',publishers],['format',formats],['genre',genres]])for(const it of items)masterDeleted.push({kind,name:it.name,deletedAt:now});
  books=[];publishers=[];formats=[];genres=[];mastersUpdatedAt=now;
  try{await saveDB();await saveMasters()}catch(e){console.error(e);toast('削除の保存に失敗しました：'+e.message);return}renderAll();toast('本棚のデータを完全に削除しました');
}
function renderManage(){document.getElementById('view-manage').innerHTML=`${header('データ管理','DATA','読み込み・書き出しと、本棚の保存場所を管理します。')}<div class="two"><div class="panel"><h3>出版社</h3><p class="smallnote">本に設定するときは、ここで登録した出版社から選択できます。</p><button class="btn primary" onclick="addMaster('publisher')">＋ 出版社を登録</button><div class="memo-list" style="margin-top:12px">${publishers.map(x=>`<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><span>${esc(x.name)}</span><button class="btn danger" onclick="removeMaster('publisher',decodeURIComponent('${idArg(x.id)}'))">削除</button></div>`).join('')||'<div class="smallnote">まだ登録されていません。</div>'}</div></div><div class="panel"><h3>フォーマット</h3><p class="smallnote">文庫・単行本などを登録して、本の入力時に選択できます。</p><button class="btn primary" onclick="addMaster('format')">＋ フォーマットを登録</button><div class="memo-list" style="margin-top:12px">${formats.map(x=>`<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><span>${esc(x.name)}</span><button class="btn danger" onclick="removeMaster('format',decodeURIComponent('${idArg(x.id)}'))">削除</button></div>`).join('')||'<div class="smallnote">まだ登録されていません。</div>'}</div></div></div><div class="panel section"><h3>ジャンル</h3><p class="smallnote">本に設定するときは、ここで登録したジャンルから選択できます。</p><button class="btn primary" onclick="addMaster(&#39;genre&#39;)">＋ ジャンルを登録</button><div class="memo-list" style="margin-top:12px">${genres.map(x=>`<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><span>${esc(x.name)}</span><button class="btn danger" onclick="removeMaster('genre',decodeURIComponent('${idArg(x.id)}'))">削除</button></div>`).join('')||'<div class="smallnote">まだ登録されていません。</div>'}</div></div><div class="two section"><div class="panel"><h3>読み込む</h3><div class="drop" id="dropZone"><strong>CSV / XLSX / JSON をここにドロップ</strong><p>今のデータと統合することも、置き換えることもできます。</p><input id="fileInput" type="file" accept=".csv,.xlsx,.xls,.json" style="display:none"><button class="btn primary" onclick="document.getElementById('fileInput').click()">ファイルを選ぶ</button></div></div><div class="panel"><h3>書き出す</h3><div class="pillbar" style="margin-bottom:12px"><button class="pill" onclick="exportCSV()">CSV</button><button class="pill" onclick="exportXLSX()">XLSX</button><button class="pill" onclick="exportJSON()">完全バックアップ JSON</button></div><div class="notice">表紙画像やメモまで残したい場合は「完全バックアップ JSON」を保存してください。</div></div></div><div class="dangerbox section"><h3>本棚を完全に削除</h3><p class="smallnote">登録した本、メモ、表紙画像など、このアプリに保存されているデータをすべて削除します。</p><button class="btn danger" onclick="clearAllData()">本棚のデータを完全削除</button></div>`;const input=document.getElementById('fileInput');if(input)input.onchange=e=>handleImportFile(e.target.files[0]);const dz=document.getElementById('dropZone');if(dz){['dragenter','dragover'].forEach(t=>dz.addEventListener(t,e=>{e.preventDefault();dz.classList.add('drag')}));['dragleave','drop'].forEach(t=>dz.addEventListener(t,e=>{e.preventDefault();dz.classList.remove('drag')}));dz.addEventListener('drop',e=>handleImportFile(e.dataTransfer.files[0]))}}
let shelfFilters={status:'all',genre:'all',publisher:'all'};
function renderBookshelf(){const saved={...shelfFilters};const data2=sortBooks(filteredBooks(saved),sortKey,sortDir);document.getElementById('view-bookshelf').innerHTML=`${header('表紙一覧','BOOKSHELF','表紙を眺めながら、本棚を探す。','<button class="btn primary" onclick="openBookEditor()">＋ 本を追加</button>')}<div class="panel" style="margin-bottom:14px"><div class="filters"><select class="field" id="filterStatus" onchange="shelfFilters.status=this.value;renderBookshelf()"><option value="all">状態：すべて</option>${unique('status').map(x=>`<option value="${esc(x)}" ${x===saved.status?'selected':''}>${esc(x)}</option>`).join('')}</select><select class="field" id="filterGenre" onchange="shelfFilters.genre=this.value;renderBookshelf()"><option value="all">ジャンル：すべて</option>${unique('genre').map(x=>`<option value="${esc(x)}" ${x===saved.genre?'selected':''}>${esc(x)}</option>`).join('')}</select><select class="field" id="filterPublisher" onchange="shelfFilters.publisher=this.value;renderBookshelf()"><option value="all">出版社：すべて</option>${unique('publisher').map(x=>`<option value="${esc(x)}" ${x===saved.publisher?'selected':''}>${esc(x)}</option>`).join('')}</select><select class="field" id="sortShelf" onchange="sortKey=this.value;sortDir=(sortKey==='title'||sortKey==='author')?1:-1;renderBookshelf()">${[['addedAt','並び：登録順'],['title','タイトル'],['author','作者'],['repetition','再読回数'],['rating','評価'],['pages','ページ数']].map(([v,l])=>`<option value="${v}" ${sortKey===v||(v==='addedAt'&&sortKey==='id')?'selected':''}>${l}</option>`).join('')}</select></div><div class="smallnote">表示 ${data2.length} / ${books.length}冊</div></div><div class="books-grid" id="booksGrid"></div>`;document.getElementById('booksGrid').innerHTML=data2.map(bookCard).join('')||'<div class="empty" style="grid-column:1/-1">条件に合う本がありません。</div>'}
function renderAll(){updateCounts();if(currentView==='dashboard')renderDashboard();else if(currentView==='bookshelf')renderBookshelf();else if(currentView==='list')renderList();else if(currentView==='insights')renderInsights();else if(currentView==='notes')renderNotes();else if(currentView==='manage'){renderManage();const manage=document.getElementById('view-manage');if(manage&&!manage.querySelector('.storage-status'))manage.insertAdjacentHTML('afterbegin',`<div class="notice storage-status" style="margin-bottom:14px">${storageStatusHTML()}</div>`)}}
function updateCounts(){document.getElementById('sideCount').textContent=books.length}
function openModal(html){document.getElementById('modal').innerHTML=html;document.getElementById('modalBack').classList.add('show')}
function closeModal(){document.getElementById('modalBack').classList.remove('show');document.getElementById('modal').innerHTML='';editingId=null;if(importChoiceResolve){const r=importChoiceResolve;importChoiceResolve=null;r('cancel')}}
function backdropClick(e){if(e.target.id==='modalBack')closeModal()}
function openBookEditor(id=''){const b=id?books.find(x=>String(x.id)===String(id)):null;editingId=id||null;const v=b||{id:nextId(),title:'',author:'',translator:'',translationType:'原書',formatId:'',publisherId:'',publisher:'',format:'',genreId:'',genre:'',repetition:0,statusId:'',status:'積読中',memo:'',think:'',rating:'',pages:'',tags:'',cover:'',addedAt:isoNow()};const currentStatus=displayStatus(v);openModal(`<div class="modal-head"><h2>${b?'本を編集':'本を追加'}</h2><button class="btn" onclick="closeModal()">閉じる</button></div><div class="modal-body"><div class="modal-grid"><div><div class="editcover" id="editCover">${coverHTML(v)}</div><div style="margin-top:9px"><input id="fCoverFile" type="file" accept="image/*" style="display:none"><button class="btn" style="width:100%" onclick="document.getElementById('fCoverFile').click()">表紙画像を選ぶ</button></div><div style="display:flex;gap:6px;margin-top:7px"><button class="btn" style="flex:1" onclick="setISBNPrompt()">ISBNから取得</button><button class="btn" style="flex:1" onclick="clearCover()">消す</button></div></div><div><div class="fieldgrid"><div class="fieldgroup full"><label>タイトル</label><input id="fTitle" value="${esc(v.title)}"></div><div class="fieldgroup"><label>作者</label><input id="fAuthor" value="${esc(v.author)}"></div><div class="fieldgroup"><label>翻訳者</label><input id="fTranslator" value="${esc(v.translator)}"></div><div class="fieldgroup"><label>出版社</label><select id="fPublisher">${masterOptions(publishers,v.publisherId,v.publisher,'出版社を選択')}</select><button class="btn" type="button" style="margin-top:5px" onclick="addMaster('publisher')">＋ 出版社を登録</button></div><div class="fieldgroup"><label>フォーマット</label><select id="fFormat">${masterOptions(formats,v.formatId,v.format,'フォーマットを選択')}</select><button class="btn" type="button" style="margin-top:5px" onclick="addMaster('format')">＋ フォーマットを登録</button></div><div class="fieldgroup"><label>ジャンル</label><select id="fGenre">${masterOptions(genres,v.genreId,v.genre,"ジャンルを選択")}</select><button class="btn" type="button" style="margin-top:5px" onclick="addMaster(&#39;genre&#39;)">＋ ジャンルを登録</button></div><div class="fieldgroup"><label>状態</label><select id="fStatus"><option ${currentStatus==='既読'?'selected':''}>既読</option><option ${currentStatus==='読み中'?'selected':''}>読み中</option><option ${currentStatus==='積読中'?'selected':''}>積読中</option>${currentStatus&&!['既読','読み中','積読中'].includes(currentStatus)?'<option value="__other__" selected>その他（'+esc(currentStatus)+'）</option>':'<option>その他</option>'}</select></div><div class="fieldgroup"><label>再読回数</label><input id="fRepetition" type="number" min="0" value="${n(v.repetition)}"></div><div class="fieldgroup"><label>評価</label><input id="fRating" type="number" min="0" max="5" step="0.5" value="${esc(v.rating)}"></div><div class="fieldgroup"><label>ページ数</label><input id="fPages" type="number" min="0" value="${esc(v.pages)}"></div><div class="fieldgroup full"><label>タグ</label><input id="fTags" value="${esc(v.tags)}" placeholder="例：哲学,小説,再読候補"></div><div class="fieldgroup full"><label>メモ</label><textarea id="fMemo">${esc(v.memo)}</textarea></div><div class="fieldgroup full"><label>感想・考え</label><textarea id="fThink">${esc(v.think)}</textarea></div></div></div></div><div class="modal-actions">${b?'<button class="btn danger" onclick="deleteBook(decodeURIComponent(\''+idArg(b.id)+'\'))\">削除</button>':''}<div style="flex:1"></div><button class="btn" onclick="closeModal()">キャンセル</button><button class="btn primary" onclick="saveBookFromForm()">保存</button></div></div>`); const file=document.getElementById('fCoverFile');file.onchange=async e=>{const f=e.target.files[0];if(f){const data=await fileToDataURL(f);document.getElementById('editCover').innerHTML=`<img src="${esc(data)}" alt="">`;document.getElementById('editCover').dataset.cover=data}}
}
function nextId(){return crypto.randomUUID()}
async function saveBookFromForm(){const b=editingId?books.find(x=>String(x.id)===String(editingId)):null;const publisherValue=document.getElementById('fPublisher').value;const formatValue=document.getElementById('fFormat').value;const genreValue=document.getElementById('fGenre').value;const publisher=findMaster(publishers,publisherValue,publisherValue==='__legacy__'?b?.publisher:'');const format=findMaster(formats,formatValue,formatValue==='__legacy__'?b?.format:'');const genre=findMaster(genres,genreValue,genreValue==='__legacy__'?b?.genre:'');const cover=document.getElementById('editCover').dataset.cover??(b?.cover||'');const statusValue=document.getElementById('fStatus').value==='__other__'?(displayStatus(b)||'その他'):text(document.getElementById('fStatus').value);const obj={...(b||{}),id:b?.id||nextId(),cover,title:text(document.getElementById('fTitle').value),author:text(document.getElementById('fAuthor').value),translator:text(document.getElementById('fTranslator').value),publisherId:publisher?.id||'',publisher:publisher?.name||(publisherValue==='__legacy__'?text(b?.publisher):''),formatId:format?.id||'',format:format?.name||(formatValue==='__legacy__'?text(b?.format):''),genreId:genre?.id||'',genre:genre?.name||(genreValue==='__legacy__'?text(b?.genre):''),status:statusValue,statusId:statusIdFor(statusValue),repetition:n(document.getElementById('fRepetition').value),rating:document.getElementById('fRating').value,pages:document.getElementById('fPages').value,tags:text(document.getElementById('fTags').value),memo:document.getElementById('fMemo').value,think:document.getElementById('fThink').value,addedAt:b?.addedAt||isoNow(),updatedAt:isoNow(),deletedAt:''}; if(!obj.title){toast('タイトルを入力してください');return}if(b)Object.assign(b,obj);else books.push(obj);if(!(await persist()))return;closeModal();renderAll();toast(b?'本を更新しました':'本を追加しました')}
async function deleteBook(id){const index=books.findIndex(b=>String(b.id)===String(id));if(index<0)return;if(!confirm('この本を削除しますか？'))return;const removed=books[index];const now=isoNow();tombstones=tombstones.filter(t=>String(t.id)!==String(id));tombstones.push({id:String(id),deletedAt:now,updatedAt:now});books=books.filter(b=>String(b.id)!==String(id));closeModal();renderAll();if(!(await persist('削除')))return;toast('削除しました','元に戻す',async()=>{removed.updatedAt=isoNow();removed.deletedAt='';tombstones=tombstones.filter(t=>String(t.id)!==String(id));books.splice(Math.min(index,books.length),0,removed);renderAll();if(await persist('復元'))toast('元に戻しました')})}
function clearCover(){document.getElementById('editCover').innerHTML='<div class="placeholder">本</div>';document.getElementById('editCover').dataset.cover=''}
function setISBNPrompt(){const isbn=prompt('ISBNを入力してください（ハイフン可）');if(!isbn)return;const clean=isbn.replace(/[^0-9Xx]/g,'');if(!clean)return;const url=`https://covers.openlibrary.org/isbn/${encodeURIComponent(clean)}-L.jpg`;document.getElementById('editCover').innerHTML=`<img src="${esc(url)}" alt="">`;document.getElementById('editCover').dataset.cover=url;document.getElementById('editCover').querySelector('img').onerror=()=>{toast('表紙を取得できませんでした');clearCover()}}
function normalizeHeader(value){return String(value??'').replace(/^\uFEFF/,'').trim().toLowerCase().replace(/[（(].*$/,'').trim().replace(/[\s　]+/g,'_')}
function normalize(raw,i){const r={};const lookup=Object.fromEntries(Object.entries(raw).map(([k,v])=>[normalizeHeader(k),v])); for(const [field,names] of Object.entries(aliases)){let val='';for(const name of names){const key=normalizeHeader(name);if(lookup[key]!==undefined&&lookup[key]!==''){val=lookup[key];break}}r[field]=field==='repetition'?n(val):text(val)} if(!r.id)r.id=String(i); if(!r.addedAt)r.addedAt=isoNow(); if(!r.status)r.status=''; return r}
function xlsxRows(sheet){const ref=sheet['!ref'];if(!ref)return[];const range=XLSX.utils.decode_range(ref);const headers=[];for(let c=range.s.c;c<=range.e.c;c++){const cell=sheet[XLSX.utils.encode_cell({r:range.s.r,c})];headers[c]=cell?.v??cell?.w??''}const rows=[];for(let r=range.s.r+1;r<=range.e.r;r++){const row={};for(let c=range.s.c;c<=range.e.c;c++){const key=headers[c];if(key===undefined||key==='')continue;const cell=sheet[XLSX.utils.encode_cell({r,c})];row[key]=cell?((cell.v!==undefined&&cell.v!==null)?cell.v:(cell.w??'')):''}row.__row=r;rows.push(row)}return rows}
async function handleImportFile(file){if(!file)return;try{const name=file.name.toLowerCase();if(name.endsWith('.json')){const obj=JSON.parse(await file.text());const incoming=Array.isArray(obj)?obj:obj.books;if(!Array.isArray(incoming))throw new Error('JSONにbooks配列がありません');await importBooks(incoming,'JSON',Array.isArray(obj)?null:obj);return}const buf=await file.arrayBuffer();const wb=XLSX.read(buf,{type:'array',cellDates:true,cellStyles:true});const sheet=wb.Sheets[wb.SheetNames[0]];const rows=xlsxRows(sheet);const entries=rows.map((r,i)=>({book:normalize(r,i+1),row:r.__row??(i+1)})).filter(e=>e.book.title||e.book.author);const incoming=entries.map(e=>e.book);if(!incoming.length)throw new Error('本の行を見つけられませんでした');const covers=await extractXlsxCovers(buf);if(covers.length){const byRow=new Map();for(const c of covers)if(!byRow.has(c.row))byRow.set(c.row,c.data);for(const e of entries)if(byRow.has(e.row))e.book.cover=byRow.get(e.row)}await importBooks(incoming,name.endsWith('.csv')?'CSV':'XLSX')}catch(e){console.error(e);toast('読み込みに失敗しました：'+e.message)}}
async function extractXlsxCovers(buf){try{if(!window.JSZip)return[];const zip=await JSZip.loadAsync(buf);const workbookXml=await zip.file('xl/workbook.xml').async('string');const relXml=await zip.file('xl/_rels/workbook.xml.rels').async('string');const p=new DOMParser();const wx=p.parseFromString(workbookXml,'application/xml');const rx=p.parseFromString(relXml,'application/xml');const rels=[...rx.getElementsByTagName('Relationship')];const sheet=wx.getElementsByTagNameNS('http://schemas.openxmlformats.org/spreadsheetml/2006/main','sheet')[0];const rid=sheet?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id');const rel=rels.find(x=>x.getAttribute('Id')===rid);if(!rel)return[];const target=rel.getAttribute('Target').replace(/^\//,'');const sheetPath=target.startsWith('xl/')?target:'xl/'+target;const sr=new DOMParser().parseFromString(await zip.file(sheetPath).async('string'),'application/xml');const drawing=sr.getElementsByTagNameNS('http://schemas.openxmlformats.org/spreadsheetml/2006/main','drawing')[0];if(!drawing)return[];const sheetRelsPath=sheetPath.replace('worksheets/','worksheets/_rels/')+'.rels';const srx=new DOMParser().parseFromString(await zip.file(sheetRelsPath).async('string'),'application/xml');const drid=drawing.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id');const drels=[...srx.getElementsByTagName('Relationship')];const drel=drels.find(x=>x.getAttribute('Id')===drid);if(!drel)return[];const dtarget=drel.getAttribute('Target');const drawingPath=(new URL(dtarget,'https://x/xl/drawings/')).pathname.replace(/^\//,'');const drawingXml=new DOMParser().parseFromString(await zip.file(drawingPath).async('string'),'application/xml');const drawingRelPath=drawingPath.replace('drawings/','drawings/_rels/')+'.rels';const drx=new DOMParser().parseFromString(await zip.file(drawingRelPath).async('string'),'application/xml');const dmap={};[...drx.getElementsByTagName('Relationship')].forEach(x=>dmap[x.getAttribute('Id')]=x.getAttribute('Target'));const anchors=[...drawingXml.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing','oneCellAnchor'),...drawingXml.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing','twoCellAnchor')];const items=[];for(const a of anchors){const fr=a.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing','from')[0];const pic=a.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing','pic')[0];if(!fr||!pic)continue;const kids=[...fr.children];const row=Number(kids.find(x=>x.localName==='row')?.textContent??0);const col=Number(kids.find(x=>x.localName==='col')?.textContent??0);const blip=pic.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main','blip')[0];if(!blip)continue;const rid2=blip.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','embed');const t=dmap[rid2]||'';const fileName=t.split('/').pop();if(!fileName||/^chart/i.test(fileName)||!(/\.(jpe?g|png|webp)$/i.test(fileName)))continue;const mediaPath='xl/media/'+fileName;const f=zip.file(mediaPath);if(!f)continue;const bytes=await f.async('base64');const ext=fileName.split('.').pop().toLowerCase();const mime=ext==='png'?'image/png':ext==='webp'?'image/webp':'image/jpeg';items.push({row,col,data:`data:${mime};base64,${bytes}`})}items.sort((a,b)=>a.row-b.row||a.col-b.col);return items}catch(e){console.warn('cover extraction',e);return[]}}
async function importBooks(incoming,kind,extra=null){const mode=await chooseImportMode(kind,incoming.length);if(mode==='cancel'){toast('読み込みを中止しました');return}const now=isoNow();fillEmptyFromExisting(incoming);let inc=incoming.map(b=>normalizeBook({...b,updatedAt:b.updatedAt||now}));for(const b of inc){if(b.cover&&String(b.cover).startsWith('data:image'))b.cover=await resizeDataURL(b.cover)}if(extra&&Array.isArray(extra.tombstones)){for(const t of extra.tombstones){if(!tombstones.some(x=>String(x.id)===String(t.id)))tombstones.push(t)}}if(extra&&extra.masters){const m=mergeMasters(currentMasters(),extra.masters);publishers=m.publishers;formats=m.formats;genres=m.genres;masterDeleted=m.deleted||[];mastersUpdatedAt=m.updatedAt||now}if(mode==='replace'){const keep=new Set(inc.map(b=>String(b.id)));for(const b of books){if(!keep.has(String(b.id))&&!tombstones.some(t=>String(t.id)===String(b.id)))tombstones.push({id:String(b.id),deletedAt:now,updatedAt:now})}books=inc.filter(b=>!b.deletedAt);tombstones=tombstones.filter(t=>!keep.has(String(t.id)))}else{const merged=mergeBookLists([...books,...tombstones],inc);books=merged.books;tombstones=merged.tombstones}ensureMastersFromBooks();try{await saveDB();await saveMasters()}catch(e){console.error(e);toast('読み込みの保存に失敗しました：'+e.message);return}renderAll();toast(`${incoming.length}冊を読み込みました`)}function flatBooks(){const exportHeaders=canonicalHeaders.filter(([,k])=>k!=='cover');return books.map(b=>Object.fromEntries(exportHeaders.map(([h,k])=>[h,b[k]??''])))}
function downloadBlob(blob,name){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},0)}
function exportCSV(){if(!window.XLSX){toast('CSV機能のライブラリを読み込めませんでした');return}const ws=XLSX.utils.json_to_sheet(flatBooks());const csv=XLSX.utils.sheet_to_csv(ws);downloadBlob(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}),`読書メモ-${fileDate()}.csv`);toast('CSVを書き出しました')}
function exportXLSX(){if(!window.XLSX){toast('XLSX機能のライブラリを読み込めませんでした');return}const ws=XLSX.utils.json_to_sheet(flatBooks());const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'読書メモ');XLSX.writeFile(wb,`読書メモ-${fileDate()}.xlsx`);toast('XLSXを書き出しました')}
function exportJSON(){const payload={app:'my-reading-library',version:2,exportedAt:isoNow(),books,masters:currentMasters(),tombstones};downloadBlob(new Blob([JSON.stringify(payload,null,2)],{type:'application/json;charset=utf-8'}),`読書メモバックアップ-${fileDate()}.json`);toast('完全バックアップを書き出しました（表紙画像を含む）')}
function storageStatusHTML(){return storagePersistence===true?'ブラウザの永続ストレージが有効です。本の情報と表紙画像はIndexedDBに保存されます。':'このブラウザでは永続ストレージを確保できない場合があります。本の情報と表紙画像はIndexedDBに保存されますが、重要なデータはJSONバックアップも保存してください。'}
function toast(msg,actionLabel,actionFn){const el=document.getElementById('toast');el.innerHTML='';const span=document.createElement('span');span.textContent=msg;el.appendChild(span);if(actionLabel&&actionFn){const btn=document.createElement('button');btn.type='button';btn.textContent=actionLabel;btn.style.cssText='margin-left:12px;background:transparent;border:1px solid currentColor;color:inherit;border-radius:999px;padding:3px 10px;cursor:pointer;font:inherit';btn.onclick=()=>{el.classList.remove('show');actionFn()};el.appendChild(btn)}el.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>el.classList.remove('show'),actionLabel?7000:2400)}

let importChoiceResolve=null;
function idArg(id){return encodeURIComponent(String(id)).replace(/'/g,'%27')}
function fileDate(){const d=new Date();const p=x=>String(x).padStart(2,'0');return `${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}`}
async function persist(action='保存'){try{await saveDB();return true}catch(e){console.error(e);toast(action+'に失敗しました：'+(e&&e.message||e));return false}}
function mergeBookFields(target,src){for(const [k,v] of Object.entries(src||{})){if(v!==''&&v!==null&&v!==undefined)target[k]=v}return target}
function fillEmptyFromExisting(incoming){const byId=new Map(books.map(b=>[String(b.id),b]));for(const b of incoming){const old=byId.get(String(b.id));if(!old)continue;const hasStatus=text(b.status)||text(b.statusId);for(const [k,v] of Object.entries(old)){if(hasStatus&&(k==='status'||k==='statusId'))continue;if(b[k]===''||b[k]===null||b[k]===undefined)b[k]=v}}return incoming}
function chooseImportMode(kind,count){return new Promise(resolve=>{importChoiceResolve=resolve;openModal(`<div class="modal-head"><h2>読み込み方法</h2><button class="btn" onclick="resolveImportChoice('cancel')">閉じる</button></div><div class="modal-body"><p>${esc(kind)}で ${count}冊を読み込みます。どうしますか？</p><div class="modal-actions" style="flex-wrap:wrap"><button class="btn primary" onclick="resolveImportChoice('merge')">既存と統合</button><button class="btn danger" onclick="resolveImportChoice('replace')">置き換え</button><button class="btn" onclick="resolveImportChoice('cancel')">中止</button></div><p class="smallnote">統合ではIDが同じ本を更新します（空欄の項目は既存の値を残します）。置き換えでは現在の本棚が読み込みデータになります。</p></div>`)})}
function resolveImportChoice(mode){const r=importChoiceResolve;importChoiceResolve=null;closeModal();if(r)r(mode)}
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&document.getElementById('modalBack')?.classList.contains('show'))closeModal();
  else if(e.key==='Enter'&&e.target&&e.target.matches&&e.target.matches('[data-book-id]')){e.preventDefault();openBookEditor(e.target.dataset.bookId)}
});
function openImport(){setView('manage');setTimeout(()=>document.getElementById('fileInput')?.click(),80)}
async function fileToDataURL(file){const raw=await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=rej;r.readAsDataURL(file)});return resizeDataURL(raw)}
async function getDB(){return getState('books')}
async function requestPersistentStorage(){try{if(!navigator.storage)return;storagePersistence=await (navigator.storage.persisted?.()||Promise.resolve(false));if(!storagePersistence&&navigator.storage.persist)storagePersistence=await navigator.storage.persist()}catch(e){console.warn('persistent storage',e);storagePersistence=false}}
async function getState(key){return await new Promise((resolve,reject)=>{const req=indexedDB.open(APP_KEY,1);req.onupgradeneeded=()=>{const db=req.result;if(!db.objectStoreNames.contains('state'))db.createObjectStore('state',{keyPath:'key'})};req.onsuccess=()=>{const db=req.result;const q=db.transaction('state','readonly').objectStore('state').get(key);q.onsuccess=()=>resolve(q.result?.value||null);q.onerror=()=>reject(q.error)};req.onerror=()=>reject(req.error)})}
async function putDB(key,value){return await new Promise((resolve,reject)=>{const req=indexedDB.open(APP_KEY,1);req.onupgradeneeded=()=>{const db=req.result;if(!db.objectStoreNames.contains('state'))db.createObjectStore('state',{keyPath:'key'})};req.onsuccess=()=>{const db=req.result;const q=db.transaction('state','readwrite').objectStore('state').put({key,value});q.onsuccess=resolve;q.onerror=()=>reject(q.error)};req.onerror=()=>reject(req.error)})}
async function saveDB(){if(loadFailed)throw new Error('初期読み込みに失敗しているため保存を中止しました');await putDB('books',books);await putDB('tombstones',tombstones);markDirty()}

/* ===== オンライン同期 (bookmemo-online) ===== */
const SYNC_PW_KEY='bookmemo-sync-password';
function deterministicId(seed){
  // 旧・連番IDやマスター名から、どの端末でも同じUUIDを作る（同じバックアップを複数端末で読んでも重複しない）
  let h1=0x811c9dc5,h2=0x01000193,h3=0xdeadbeef,h4=0x41c64e6d;
  for(let i=0;i<seed.length;i++){const c=seed.charCodeAt(i);h1=Math.imul(h1^c,0x01000193);h2=Math.imul(h2+c,0x85ebca6b);h3=Math.imul(h3^c,0xc2b2ae35);h4=Math.imul(h4+c,0x27d4eb2f)}
  const hex=x=>(x>>>0).toString(16).padStart(8,'0');
  const h=hex(h1)+hex(h2)+hex(h3)+hex(h4);
  return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-${(8+(parseInt(h[16],16)%4)).toString(16)}${h.slice(17,20)}-${h.slice(20,32)}`;
}
const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function normalizeBook(b){
  const out={...b};
  out.id=UUID_RE.test(text(out.id))?text(out.id):deterministicId('book:'+text(out.id||''));
  out.updatedAt=text(out.updatedAt)||text(out.addedAt)||'';
  out.deletedAt=text(out.deletedAt)||'';
  // status と statusId の食い違い（編集で status だけ変わり古い statusId が残った等）を直す。
  // status があればそれを正として statusId を合わせ、無ければ statusId から status を補う。
  if(text(out.status))out.statusId=statusIdFor(out.status);
  else if(displayStatus(out)){out.status=displayStatus(out);out.statusId=statusIdFor(out.status)}
  return out;
}
function bookTime(b){const t=Date.parse(b?.updatedAt||b?.deletedAt||b?.addedAt||'');return Number.isFinite(t)?t:0}
function mergeBookLists(a,b){
  const map=new Map();
  for(const raw of [...(a||[]),...(b||[])]){
    if(!raw||raw.id===undefined)continue;
    const book=normalizeBook(raw);
    const cur=map.get(book.id);
    if(!cur||bookTime(book)>=bookTime(cur))map.set(book.id,book);
  }
  const books=[],tombs=[];
  for(const book of map.values()){
    if(book.deletedAt&&Date.parse(book.deletedAt)>=bookTime({...book,updatedAt:book.updatedAt}))tombs.push({id:book.id,deletedAt:book.deletedAt,updatedAt:book.updatedAt||book.deletedAt});
    else if(book.deletedAt&&!book.title)tombs.push({id:book.id,deletedAt:book.deletedAt,updatedAt:book.updatedAt||book.deletedAt});
    else books.push({...book,deletedAt:''});
  }
  return {books,tombstones:tombs};
}
function currentMasters(){return {publishers,formats,genres,deleted:masterDeleted,updatedAt:mastersUpdatedAt}}
function mergeMasterList(kind,prefix,a,b,deleted){
  const map=new Map();
  for(const raw of [...(a||[]),...(b||[])]){
    const name=text(raw?.name);if(!name)continue;
    const key=name.toLowerCase();
    const item={id:deterministicId('master:'+prefix+':'+key),name,updatedAt:text(raw.updatedAt)||''};
    const cur=map.get(key);
    if(!cur||Date.parse(item.updatedAt||0)>=Date.parse(cur.updatedAt||0))map.set(key,item);
  }
  for(const d of deleted||[]){
    if(d.kind!==kind)continue;
    const key=text(d.name).toLowerCase();const cur=map.get(key);
    if(cur&&Date.parse(d.deletedAt||0)>=Date.parse(cur.updatedAt||0))map.delete(key);
  }
  return [...map.values()].sort((x,y)=>x.name.localeCompare(y.name,'ja'));
}
function mergeMasters(a,b){
  a=a||{};b=b||{};
  const delMap=new Map();
  for(const d of [...(a.deleted||[]),...(b.deleted||[])]){
    const key=d.kind+':'+text(d.name).toLowerCase();const cur=delMap.get(key);
    if(!cur||Date.parse(d.deletedAt||0)>Date.parse(cur.deletedAt||0))delMap.set(key,d);
  }
  const deleted=[...delMap.values()];
  return {
    publishers:mergeMasterList('publisher','pub',a.publishers,b.publishers,deleted),
    formats:mergeMasterList('format','fmt',a.formats,b.formats,deleted),
    genres:mergeMasterList('genre','gen',a.genres,b.genres,deleted),
    deleted,
    updatedAt:(Date.parse(a.updatedAt||0)>Date.parse(b.updatedAt||0)?a.updatedAt:b.updatedAt)||''
  };
}
function ensureMastersFromBooks(){
  const m=mergeMasters(currentMasters(),{
    publishers:books.filter(b=>text(b.publisher)).map(b=>({name:text(b.publisher)})),
    formats:books.filter(b=>text(b.format)).map(b=>({name:text(b.format)})),
    genres:books.filter(b=>text(b.genre)).map(b=>({name:text(b.genre)})),
    deleted:[],updatedAt:''
  });
  publishers=m.publishers;formats=m.formats;genres=m.genres;
  for(const b of books){
    const p=findMaster(publishers,'',b.publisher),f=findMaster(formats,'',b.format),g=findMaster(genres,'',b.genre);
    if(p)b.publisherId=p.id;if(f)b.formatId=f.id;if(g)b.genreId=g.id;
  }
}
async function resizeDataURL(dataUrl,maxSide=600){
  try{
    if(!String(dataUrl).startsWith('data:image')||String(dataUrl).startsWith('data:image/svg'))return dataUrl;
    const img=await new Promise((res,rej)=>{const i=new Image();i.onload=()=>res(i);i.onerror=rej;i.src=dataUrl});
    const scale=Math.min(1,maxSide/Math.max(img.naturalWidth,img.naturalHeight));
    if(scale>=1&&dataUrl.length<400000)return dataUrl;
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
    canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',0.82);
  }catch(e){console.warn('cover resize',e);return dataUrl}
}
function setSyncStatus(label,detail=''){
  const el=document.getElementById('syncStatus');if(el)el.textContent='同期: '+label;
  const d=document.getElementById('syncDetail');if(d)d.textContent=detail;
}
function markDirty(){
  syncMeta.dirty=true;
  putDB('syncMeta',syncMeta).catch(()=>{});
  if(syncReady){setSyncStatus('未送信');clearTimeout(syncTimer);syncTimer=setTimeout(()=>pushSync(),900)}
}
async function saveSyncMeta(){await putDB('syncMeta',syncMeta)}
function syncPassword(){return localStorage.getItem(SYNC_PW_KEY)||''}
function apiUrl(query=''){
  // ページURLが /bookmemo（末尾スラッシュなし）でも同じフォルダの
  // api.php を指すようにする。相対パスのままだと /api.php を見に行く。
  let path=location.pathname;
  if(!path.endsWith('/')&&!/\.html?$/.test(path))path+='/';
  return path.replace(/[^/]*$/,'')+'api.php'+query;
}
function responseSnippet(text){
  // エラー時に原因を見られるよう応答の先頭だけを出す。
  // パスワードが混ざっていたら伏せる。
  let s=String(text||'').replace(/\s+/g,' ').trim().slice(0,300);
  const pw=syncPassword();
  if(pw)s=s.split(pw).join('***');
  return s||'(空の応答)';
}
async function apiFetch(method,body,query=''){
  const res=await fetch(apiUrl(query),{method,headers:{'Content-Type':'application/json','Authorization':'Bearer '+syncPassword(),'X-Sync-Password':syncPassword()},body:body?JSON.stringify(body):undefined,cache:'no-store'});
  // サーバー側の警告文などがJSONの前後に混ざっても読めるよう、
  // 本文からJSON部分を取り出して解釈する。
  let data=null,text='';
  try{
    text=await res.text();
    try{data=JSON.parse(text)}catch(e){
      const start=text.indexOf('{'),end=text.lastIndexOf('}');
      if(start>=0&&end>start){try{data=JSON.parse(text.slice(start,end+1))}catch(e2){}}
    }
  }catch(e){}
  return {status:res.status,data,text,contentType:res.headers.get('content-type')||''};
}
function apiErrorDetail(r){
  const serverMsg=r.data&&(r.data.message||r.data.error);
  return 'HTTP '+r.status+(r.contentType?' / '+r.contentType:'')+(serverMsg?' / '+serverMsg:'')+' / 応答: '+responseSnippet(r.text);
}
async function ensurePassword(setupRequired){
  if(setupRequired){
    const pw=prompt('初回セットアップ：同期パスワードを決めてください（8文字以上）。他の端末でも同じパスワードを使います。');
    if(!pw)return false;
    if(pw.length<8){toast('パスワードは8文字以上にしてください');return false}
    const r=await apiFetch('POST',{password:pw},'?action=setup');
    if(r.status!==200){console.warn('setup',apiErrorDetail(r));setSyncStatus('エラー','セットアップに失敗しました。'+apiErrorDetail(r));toast('セットアップに失敗しました');return false}
    localStorage.setItem(SYNC_PW_KEY,pw);return true;
  }
  const pw=prompt('同期パスワードを入力してください');
  if(!pw)return false;
  localStorage.setItem(SYNC_PW_KEY,pw);return true;
}
function localStatePayload(){
  return {books:[...books,...tombstones.map(t=>({id:t.id,deletedAt:t.deletedAt,updatedAt:t.updatedAt||t.deletedAt}))],masters:currentMasters()};
}
async function applyMerged(remote){
  const local=localStatePayload();
  const mergedBooks=mergeBookLists(local.books,remote?.books||[]);
  books=mergedBooks.books;tombstones=mergedBooks.tombstones;
  const m=mergeMasters(local.masters,remote?.masters||{});
  publishers=m.publishers;formats=m.formats;genres=m.genres;masterDeleted=m.deleted||[];mastersUpdatedAt=m.updatedAt||'';
  ensureMastersFromBooks();
  await putDB('books',books);await putDB('tombstones',tombstones);
  await putDB('masters',currentMasters());
  return JSON.stringify(localStatePayload())!==JSON.stringify({books:remote?.books||[],masters:remote?.masters||{}});
}
async function pushSync(){
  if(loadFailed||syncing||!syncReady)return;
  syncing=true;setSyncStatus('送信中…');
  try{
    for(let attempt=0;attempt<3;attempt++){
      const payload={baseVersion:syncMeta.version,...localStatePayload()};
      let r=await apiFetch('PUT',payload);
      if(r.status===405)r=await apiFetch('POST',{action:'save',...payload});
      if(r.status===200&&typeof r.data?.version==='number'){syncMeta={version:r.data.version,dirty:false};await saveSyncMeta();setSyncStatus('済み','最終同期: '+new Date().toLocaleString('ja-JP'));return}
      if(r.status===409&&r.data?.state){
        syncMeta.version=r.data.state.version;
        await applyMerged(r.data.state);renderAll();continue;
      }
      throw new Error(apiErrorDetail(r));
    }
    throw new Error('競合を解決できませんでした');
  }catch(e){
    console.warn('pushSync',e);syncMeta.dirty=true;await saveSyncMeta().catch(()=>{});
    setSyncStatus('未送信（エラー）','送信できませんでした。'+e.message);
  }finally{syncing=false}
}
async function syncNow(manual=false){
  if(loadFailed){setSyncStatus('エラー','初期読み込みに失敗したため同期を中止しました。ページを再読み込みしてください。');return}
  if(syncing)return;
  syncing=true;setSyncStatus('確認中…');
  try{
    let r=await apiFetch('GET');
    if(r.status===401){
      syncing=false;
      const ok=await ensurePassword(!!r.data?.setup_required);
      if(!ok){setSyncStatus('未設定','パスワードを設定すると同期が始まります。');return}
      return syncNow(manual);
    }
    if(r.status!==200)throw new Error(apiErrorDetail(r));
    const remote=r.data?.state;
    if(!remote||typeof remote!=='object')throw new Error('サーバー応答が不正です。'+apiErrorDetail(r));
    const differs=await applyMerged(remote);
    syncMeta.version=Number(remote.version)||0;syncReady=true;
    renderAll();
    if(differs||syncMeta.dirty){syncing=false;await pushSync()}
    else{syncMeta.dirty=false;await saveSyncMeta();setSyncStatus('済み','最終同期: '+new Date().toLocaleString('ja-JP'))}
  }catch(e){
    console.warn('syncNow',e);
    setSyncStatus(navigator.onLine?'エラー':'オフライン','同期できませんでした。編集内容はこの端末に保存されています。'+e.message);
    if(manual)toast('同期できませんでした');
  }finally{syncing=false}
}
function changeSyncPassword(){localStorage.removeItem(SYNC_PW_KEY);syncReady=false;syncNow(true)}
function forgetSyncPassword(){localStorage.removeItem(SYNC_PW_KEY);syncReady=false;setSyncStatus('未設定','この端末からパスワードを消しました。');toast('パスワードを消しました')}
window.addEventListener('online',()=>{if(syncMeta.dirty)syncNow()});

async function init(){
  try{
    await requestPersistentStorage();
    const saved=await getDB();books=Array.isArray(saved)?saved.map(normalizeBook).filter(b=>!b.deletedAt):[];
    const savedTombs=await getState('tombstones');tombstones=Array.isArray(savedTombs)?savedTombs:[];
    const savedMasters=await getState('masters');
    publishers=Array.isArray(savedMasters?.publishers)?savedMasters.publishers:[];
    formats=Array.isArray(savedMasters?.formats)?savedMasters.formats:[];
    genres=Array.isArray(savedMasters?.genres)?savedMasters.genres:[];
    masterDeleted=Array.isArray(savedMasters?.deleted)?savedMasters.deleted:[];
    mastersUpdatedAt=text(savedMasters?.updatedAt);
    const savedMeta=await getState('syncMeta');
    if(savedMeta&&typeof savedMeta==='object')syncMeta={version:Number(savedMeta.version)||0,dirty:!!savedMeta.dirty};
    ensureMastersFromBooks();
    await putDB('books',books);await putDB('tombstones',tombstones);await putDB('masters',currentMasters());
  }catch(e){console.warn(e);loadFailed=true;books=[];publishers=[];formats=[];genres=[]}
  document.querySelectorAll('.navbtn').forEach(b=>b.addEventListener('click',()=>setView(b.dataset.view)));
  document.getElementById('globalSearch').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(renderAll,180)});
  renderAll();
  if(loadFailed)toast('データの読み込みに失敗しました。上書き防止のため保存と同期を止めています。再読み込みしてください');else syncNow();
}
init();
