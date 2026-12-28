'use strict';
{
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// ---- Animations (désactivées si le téléphone demande de réduire les animations) ----
const calme=matchMedia('(prefers-reduced-motion: reduce)').matches;
const revele=('IntersectionObserver' in window)?new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add('vu');revele.unobserve(e.target)}}),{rootMargin:'0px 0px -8% 0px'}):null;
function animerFiche(){if(calme||!revele)return;$('#form').querySelectorAll('section').forEach(x=>{x.classList.add('rev');revele.observe(x)})}
function rejouer(el,cls){if(!el||calme)return;el.classList.remove(cls);void el.offsetWidth;el.classList.add(cls);el.addEventListener('animationend',()=>el.classList.remove(cls),{once:true})}
let listeAnimee=false;
function compter(el,vers){const de=+el.dataset.v||0;el.dataset.v=vers;if(calme||de===vers){el.textContent=vers;return}const t0=performance.now();const pas=t=>{const k=Math.min(1,(t-t0)/500);el.textContent=Math.round(de+(vers-de)*(1-(1-k)**3));if(k<1)requestAnimationFrame(pas)};requestAnimationFrame(pas)}
const STATUTS=['En cours','Pièces manquantes','Complet','Contrat signé'];

const SECTIONS=[
 {t:'1. Identité de l’agence',f:[
  ['forme','Forme juridique','select',['A – Société','B – Établissement sous patente']],
  ['nom','Nom commercial'],
  ['denomination','Dénomination exacte ou nom de l’établissement'],
  ['formeJur','Forme et capital (société)'],
  ['rccm','N° RCCM (société)'],
  ['patente','N° de patente, date, autorité (établissement)'],
  ['idnat','Id. Nat.'],
  ['nif','NIF'],
  ['autorisation','Autorisation de transport : n° et validité'],
  ['siege','Adresse du siège (n°, avenue, quartier, commune, ville)','area'],
  ['representant','Représentant qui signe : nom et fonction'],
  ['pieceId','Pièce d’identité du représentant et n°'],
  ['naissance','Date et lieu de naissance (établissement)'],
  ['assurance','Assurance RC passagers et colis : compagnie, n°, échéance'],
  ['tva','Situation de TVA','select',['Non assujettie','Assujettie']],
  ['factNorm','Émet déjà des factures normalisées','select',['Non','Oui']]
 ]},
 {t:'2. Contacts',l:'contacts',item:'Contact',c:[['role','Rôle'],['nom','Nom'],['tel','Téléphone','tel'],['wa','WhatsApp','tel'],['email','E-mail','email']]},
 {t:'Guichets',l:'guichets',item:'Guichet',c:[['nom','Nom du guichet'],['adresse','Adresse'],['ville','Ville'],['heures','Heures d’ouverture'],['especes','Ventes en espèces','select',['Oui','Non']]]},
 {t:'Agents qui auront un compte',l:'agents',item:'Agent',c:[['nom','Nom et prénoms'],['guichet','Guichet'],['role','Rôle','select',['Vente','Embarquement','Caisse','Responsable']],['tel','Téléphone','tel']]},
 {t:'3. Bus',l:'bus',item:'Bus',c:[['num','N° interne'],['immat','Immatriculation'],['modele','Marque et modèle'],['places','Places assises','number'],['type','Bus propre ou loué','select',['Propre','Loué']],['ct','Contrôle technique jusqu’au','date'],['assu','Assurance jusqu’au','date']]},
 {t:'Trajets et horaires',l:'trajets',item:'Trajet',c:[['dep','Départ'],['arr','Arrivée'],['arrets','Arrêts intermédiaires'],['duree','Durée réelle'],['prix','Prix du billet (CDF)','number'],['bagages','Franchise bagages (kg)','number'],['jours','Jours'],['heures','Heures de départ']]},
 {t:'Colis',f:[
  ['colis','Transporte des colis','select',['Oui','Non']],
  ['colisTarif','Tarif (par kg, par taille, forfait) et montant'],
  ['colisMax','Valeur maximale et indemnité en cas de perte'],
  ['colisRefus','Marchandises refusées']
 ]},
 {t:'4. Versements',f:[
  ['momo','N° Mobile Money qui reçoit la part de l’agence','tel'],
  ['operateur','Opérateur','select',['M-Pesa','Airtel Money','Orange Money']],
  ['titulaire','Nom du titulaire du numéro'],
  ['banque','Compte bancaire : banque, titulaire, n° (s’il existe)'],
  ['mode','Mode d’encaissement','select',['Versement direct (recommandé)','Guichet seulement']],
  ['rythme','Règlement des ventes au guichet','select',['Chaque semaine','Chaque mois']]
 ]},
 {t:'Activité actuelle',f:[
  ['departs','Départs par semaine','number'],
  ['voyageurs','Voyageurs par mois','number'],
  ['especesPct','Part des billets payés en espèces (%)','number'],
  ['outil','Outil de vente actuel (carnet, Excel, logiciel…)'],
  ['essai','Début souhaité de la période d’essai','date']
 ]},
 {t:'Pièces reçues',p:[['pid','Pièce d’identité du représentant ou du propriétaire'],['prccm','RCCM et Id. Nat. (société) ou patente (établissement)'],['pnif','NIF, et attestation de TVA si assujettie'],['paut','Autorisation de transport public de voyageurs'],['passu','Attestation d’assurance passagers et colis'],['pbus','Pour chaque bus : carte grise, contrôle technique, assurance, 2 photos, contrat de location si loué']]},
 {t:'Suivi',f:[
  ['statut','Statut de la fiche','select',STATUTS],
  ['notes','Notes de l’équipe','area']
 ]}
];
const PIECES=SECTIONS.find(s=>s.p).p;

const uid=()=>crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+Math.random().toString(36).slice(2);
const blank=()=>({id:uid(),statut:'En cours',forme:'A – Société',tva:'Non assujettie',factNorm:'Non',colis:'Oui',operateur:'M-Pesa',mode:'Versement direct (recommandé)',rythme:'Chaque semaine',
 contacts:[{role:'Responsable de l’agence'},{role:'Comptabilité ou caisse'},{role:'Urgence le jour du départ'}],guichets:[{especes:'Oui'}],agents:[{role:'Vente'}],bus:[{type:'Propre'}],trajets:[{}],pieces:{}});

let state={cur:blank(),dirty:false,saved:false};
let docs=[],docsCur=[],db=true,saving=false,loaded=false;

function field([k,lab,type,opts],val,attrs){
 const id='f-'+attrs.replace(/\W+/g,'-');
 let ctl;
 if(type==='select')ctl=`<select id="${id}" ${attrs}>${opts.map(o=>`<option${o===val?' selected':''}>${esc(o)}</option>`).join('')}</select>`;
 else if(type==='area')ctl=`<textarea id="${id}" ${attrs}>${esc(val)}</textarea>`;
 else ctl=`<input id="${id}" type="${type||'text'}" ${type==='number'?'inputmode="numeric"':''} value="${esc(val)}" ${attrs}>`;
 return `<label class="${type==='area'?'wide':''}">${esc(lab)}${ctl}</label>`;
}

function renderForm(){
 const c=state.cur;
 $('#form').innerHTML=SECTIONS.map(s=>{
  let body='';
  if(s.f)body=`<div class="grid">${s.f.map(f=>field(f,c[f[0]]??(f[2]==='select'?f[3][0]:''),`data-k="${f[0]}"`)).join('')}</div>`;
  else if(s.l){
   const rows=c[s.l]||[];
   body=`<div class="rows">${rows.map((r,i)=>`<div class="row"><div class="rowhead"><span>${esc(s.item)} ${i+1}</span><button type="button" data-rm="${s.l}" data-i="${i}">Retirer</button></div><div class="grid">${s.c.map(col=>field(col,r[col[0]]??(col[2]==='select'?col[3][0]:''),`data-l="${s.l}" data-i="${i}" data-c="${col[0]}"`)).join('')}</div></div>`).join('')}</div><button type="button" class="add" data-add="${s.l}">Ajouter : ${esc(s.item.toLowerCase())}</button>`;
  } else if(s.p){
   body=`<p class="note">${state.saved?'Joignez les pièces en PDF ou en photo (10 Mo au plus par fichier).':'Enregistrez la fiche une première fois pour pouvoir joindre les pièces.'}</p><div class="checks">${s.p.map(([k,lab])=>`<div><label><input type="checkbox" id="p-${k}" data-p="${k}"${c.pieces?.[k]?' checked':''}>${esc(lab)}</label><div class="docs">${(docsCur.filter(d=>d.piece===k)).map(d=>`<div class="doc"><a href="/api/documents/${esc(d.id)}" target="_blank" rel="noopener">${esc(d.nom)}</a><small>${Math.ceil(d.taille/1024)} Ko</small>${peutRetirer(d)?`<button type="button" data-deldoc="${esc(d.id)}">Retirer</button>`:''}</div>`).join('')}${state.saved&&peutEcrire()?`<label class="up">+ Joindre un fichier<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" data-up="${k}"></label>`:''}</div></div>`).join('')}</div>`;
  }
  return `<section><h2>${esc(s.t)}</h2>${body}</section>`;
 }).join('');
 appliquerRole();
}

function setMsg(t){const m=$('#msg');m.textContent=t;rejouer(m,'flash')}
function touch(){state.dirty=true;setMsg(state.saved?'Modifications non enregistrées.':'Nouvelle fiche, pas encore enregistrée.');snap()}

$('#form').addEventListener('input',e=>{
 const t=e.target,c=state.cur;
 if(t.dataset.k)c[t.dataset.k]=t.value;
 else if(t.dataset.l){c[t.dataset.l][+t.dataset.i][t.dataset.c]=t.value}
 else if(t.dataset.p){c.pieces={...c.pieces,[t.dataset.p]:t.checked}}
 else if(t.dataset.up)return;
 else return;
 touch();
});
$('#form').addEventListener('change',e=>{if(e.target.dataset.up){envoyer(e.target);return}if(e.target.dataset.p){state.cur.pieces={...state.cur.pieces,[e.target.dataset.p]:e.target.checked};touch()}});
$('#form').addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.dataset.add){const l=b.dataset.add;(state.cur[l]??=[]).push({});renderForm();touch();const n=$('#form').querySelector(`[data-add="${l}"]`)?.previousElementSibling?.lastElementChild;if(n&&!calme){n.classList.add('nouveau');n.querySelector('input,select')?.focus({preventScroll:true});n.scrollIntoView({block:'nearest',behavior:'smooth'})}}
 if(b.dataset.deldoc){retirerDoc(b.dataset.deldoc);return}
 if(b.dataset.rm){const row=b.closest('.row'),fin=()=>{state.cur[b.dataset.rm].splice(+b.dataset.i,1);renderForm();touch()};if(calme||!row)fin();else{row.classList.add('sortie');setTimeout(fin,200)}}
});
$('#form').addEventListener('submit',e=>e.preventDefault());

function pieceCount(d){return PIECES.filter(([k])=>d.pieces?.[k]).length}
function renderList(){
 const q=$('#q').value.trim().toLowerCase();
 const box=$('#list');
 const rows=docs.filter(d=>!q||[d.nom,d.denomination,d.representant,d.siege].join(' ').toLowerCase().includes(q));
 if(!loaded){}
 else if(!rows.length)box.innerHTML=`<p class="empty">${docs.length?'Aucune fiche ne correspond.':'Aucune fiche pour l’instant. Remplissez la première ci-contre.'}</p>`;
 else box.innerHTML=rows.map((d,i)=>`<button type="button" class="card" style="--i:${Math.min(i,12)}" data-id="${esc(d.id)}" aria-current="${d.id===state.cur.id}"><b>${esc(d.nom||d.denomination||'Agence sans nom')}</b><small>${esc((d.forme||'').slice(0,1)==='B'?'Modèle B – sous patente':'Modèle A – société')} · ${esc(d.statut||'En cours')}</small><small>Pièces : ${pieceCount(d)}/${PIECES.length} · mise à jour le ${d.updated?new Date(d.updated).toLocaleDateString('fr-FR'):'—'}</small></button>`).join('');
 const n=s=>docs.filter(d=>(d.statut||'En cours')===s).length;
 const figs=$('#figs'),vals=[['Fiches',docs.length,''],...STATUTS.map(s=>[s,n(s),s==='Pièces manquantes'?'hot':''])];
 if(figs.children.length!==vals.length)figs.innerHTML=vals.map(([l,,c])=>`<div class="${c}"><b>0</b><span>${esc(l)}</span></div>`).join('');
 vals.forEach(([,v],i)=>compter(figs.children[i].firstElementChild,v));
 if(loaded&&!listeAnimee&&rows.length){listeAnimee=true;box.classList.add('entree');setTimeout(()=>box.classList.remove('entree'),1200)}
}
$('#q').addEventListener('input',renderList);
$('#list').addEventListener('click',e=>{
 const b=e.target.closest('.card');if(!b)return;
 const d=docs.find(x=>x.id===b.dataset.id);if(!d)return;
 if(state.dirty&&d.id!==state.cur.id&&!confirmerAbandon())return;
 state={cur:structuredClone(d),dirty:false,saved:true};
 docsCur=[];renderForm();animerFiche();renderList();hideConfirm();setMsg('Fiche ouverte : '+(d.nom||d.denomination||'agence'));chargerDocs();
 $('#form').scrollIntoView({block:'start'});
});
$('#new').addEventListener('click',()=>{if(state.dirty&&!confirmerAbandon())return;state={cur:blank(),dirty:false,saved:false};docsCur=[];renderForm();animerFiche();renderList();hideConfirm();setMsg('Nouvelle fiche, pas encore enregistrée.');snap();$('#form').scrollIntoView({block:'start'})});

$('#save').addEventListener('click',async()=>{
 if(saving)return;
 if(!state.cur.nom&&!state.cur.denomination){setMsg('Indiquez au moins le nom de l’agence.');return}
 saving=true;setMsg('Enregistrement…');
 try{const premier=!state.saved;const data=await api('PUT','/api/agences/'+encodeURIComponent(state.cur.id),state.cur);state.cur.updated=data.updated;state.dirty=false;state.saved=true;setMsg('Fiche enregistrée.');rejouer($('#save'),'ok');await rafraichir();if(premier)renderForm()}
 catch(err){setMsg('Échec de l’enregistrement : '+(err?.message||'réessayez.'))}
 saving=false;
});

function hideConfirm(){$('#confirm').classList.remove('on');$('#del').hidden=moi.role!=='admin'}
$('#del').addEventListener('click',()=>{if(!state.saved){state={cur:blank(),dirty:false,saved:false};renderForm();setMsg('Fiche vidée.');snap();return}$('#del').hidden=true;$('#confirm').classList.add('on')});
$('#delno').addEventListener('click',hideConfirm);
$('#delyes').addEventListener('click',async()=>{
 try{await api('DELETE','/api/agences/'+encodeURIComponent(state.cur.id));state={cur:blank(),dirty:false,saved:false};docsCur=[];renderForm();setMsg('Fiche supprimée.');await rafraichir()}
 catch(err){setMsg('Suppression impossible : '+(err?.message||''))}
 hideConfirm();
});

function asText(){
 const c=state.cur,L=[];
 for(const s of SECTIONS){
  L.push('','== '+s.t+' ==');
  if(s.f)s.f.forEach(([k,lab])=>{if(c[k])L.push(lab+' : '+c[k])});
  if(s.l)(c[s.l]||[]).forEach((r,i)=>{const v=s.c.filter(([k])=>r[k]).map(([k,lab])=>lab+' : '+r[k]);if(v.length)L.push(s.item+' '+(i+1)+' – '+v.join(' ; '))});
  if(s.p)s.p.forEach(([k,lab])=>L.push((c.pieces?.[k]?'[x] ':'[ ] ')+lab));
 }
 return ('Fiche agence KangaPlace – '+(c.nom||c.denomination||'')+'\n'+L.join('\n')).trim();
}
$('#copy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(asText());setMsg('Fiche copiée.')}catch{setMsg('Copie refusée par le navigateur.')}});

addEventListener('beforeunload',e=>{if(state.dirty)e.preventDefault()});

let abandon=false;
function confirmerAbandon(){if(abandon){abandon=false;return true}abandon=true;setMsg('Modifications non enregistrées : cliquez à nouveau pour les abandonner.');setTimeout(()=>abandon=false,5000);return false}
function snap(){}
async function api(method,url,body){
 const r=await fetch(url,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,credentials:'same-origin'});
 if(r.status===401){montrerLogin();throw new Error('Connexion requise.')}
 const j=await r.json().catch(()=>({}));
 if(r.status===403&&j.code==='2fa_requise'){infoMoi.doitActiver=true;ouvrirSecurite(true)}
 if(!r.ok)throw new Error(j.erreur||('Erreur '+r.status));
 return j;
}
async function rafraichir(){
 try{docs=await api('GET','/api/agences');loaded=true;renderList()}
 catch(err){$('#list').innerHTML='<p class="empty">'+esc('Impossible de charger les fiches : '+err.message)+'</p>'}
}
async function chargerDocs(){
 if(!state.saved){docsCur=[];return}
 const id=state.cur.id;
 try{const l=await api('GET','/api/agences/'+encodeURIComponent(id)+'/documents');if(state.cur.id===id){docsCur=l;renderForm()}}catch(err){setMsg(err.message)}
}
async function envoyer(inp){
 const f=inp.files[0];if(!f)return;
 if(f.size>10*1024*1024){setMsg('Fichier trop lourd (10 Mo au plus).');inp.value='';return}
 const fd=new FormData();fd.append('piece',inp.dataset.up);fd.append('fichier',f);
 setMsg('Envoi de « '+f.name+' »…');
 try{
  const r=await fetch('/api/agences/'+encodeURIComponent(state.cur.id)+'/documents',{method:'POST',body:fd,credentials:'same-origin'});
  const j=await r.json().catch(()=>({}));
  if(r.status===401){montrerLogin();return}
  if(!r.ok)throw new Error(j.erreur||'Envoi refusé.');
  docsCur.push(j);
  if(!state.cur.pieces?.[inp.dataset.up]){state.cur.pieces={...state.cur.pieces,[inp.dataset.up]:true};touch()}
  renderForm();setMsg('Fichier joint.'+(state.dirty?' Pensez à enregistrer la fiche.':''));
 }catch(err){setMsg(err.message)}
}
async function retirerDoc(id){
 try{await api('DELETE','/api/documents/'+encodeURIComponent(id));docsCur=docsCur.filter(d=>d.id!==id);renderForm();setMsg('Fichier retiré.')}catch(err){setMsg(err.message)}
}
// ---- Rôles ----
// Le serveur vérifie chaque action ; ici on masque seulement ce que le rôle ne permet pas.
let moi={utilisateur:'',role:'lecteur'};
const ROLE_NOM={admin:'administrateur',editeur:'éditeur',lecteur:'lecteur'};
function peutEcrire(){return moi.role==='admin'||moi.role==='editeur'}
function peutRetirer(d){return moi.role==='admin'||(moi.role==='editeur'&&d.ajoutePar===moi.utilisateur)}
function connecte(j){moi={utilisateur:j.utilisateur,role:j.role||'lecteur'};$('#who').textContent='('+j.utilisateur+', '+ROLE_NOM[moi.role]+')';appliquerRole();renderForm();animerFiche();if(moi.role==='admin'){chargerComptes();etatNuit()}}
function appliquerRole(){
 const ro=!peutEcrire();
 document.body.classList.toggle('ro',ro);
 $('#form').querySelectorAll('input,select,textarea').forEach(e=>{e.disabled=ro});
 $('#save').hidden=ro;$('#new').hidden=ro;
 $('#del').hidden=moi.role!=='admin'||$('#confirm').classList.contains('on');
 $('#dl').hidden=moi.role!=='admin';if(moi.role!=='admin')$('#nuit').hidden=true;
 $('#comptes').hidden=moi.role!=='admin';
 if(ro)setMsg('Consultation seulement (rôle lecteur).');
}

// ---- Sauvegardes de nuit sur le VPS (administrateur) ----
async function etatNuit(){
 const el=$('#nuit');
 try{
  const l=await api('GET','/api/sauvegardes-nuit');
  el.hidden=false;
  if(!l.length){el.textContent='Aucune sauvegarde de nuit sur le VPS pour l’instant.';el.classList.add('alerte');return}
  const h=(Date.now()-l[0].quand)/3600000;
  const d=new Date(l[0].quand).toLocaleString('fr-FR',{weekday:'long',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'});
  el.textContent=h>36?`Attention : la dernière sauvegarde de nuit date du ${d}. Vérifiez le minuteur sur le VPS.`:`Dernière sauvegarde de nuit : ${d} (${l.length} conservée${l.length>1?'s':''}).`;
  el.classList.toggle('alerte',h>36);
 }catch{el.hidden=true}
}

// ---- Comptes (administrateur) ----
async function chargerComptes(){
 try{
  const l=await api('GET','/api/utilisateurs');
  $('#ulist').innerHTML=l.map(u=>`<div class="urow"><b>${esc(u.nom)}</b><select data-urole="${esc(u.nom)}" aria-label="Rôle de ${esc(u.nom)}">${Object.keys(ROLE_NOM).map(r=>`<option value="${r}"${r===u.role?' selected':''}>${ROLE_NOM[r]}</option>`).join('')}</select><span class="badge${u.deuxFacteurs?' on':''}" title="Double authentification">${u.deuxFacteurs?'2FA':'sans 2FA'}</span>${u.nom===moi.utilisateur?'<small>vous</small>':`<span><button type="button" data-udel="${esc(u.nom)}">Supprimer</button>${u.deuxFacteurs?` <button type="button" data-u2fa="${esc(u.nom)}">Retirer la 2FA</button>`:''}</span>`}</div>`).join('');
 }catch(err){$('#umsg').textContent=err.message}
}
$('#ulist').addEventListener('change',async e=>{
 const n=e.target.dataset.urole;if(!n)return;
 try{await api('PUT','/api/utilisateurs/'+encodeURIComponent(n),{role:e.target.value});$('#umsg').textContent='Rôle de '+n+' modifié.'}
 catch(err){$('#umsg').textContent=err.message;chargerComptes()}
});
let udelConfirme='';
let u2faConfirme='';
$('#ulist').addEventListener('click',async e=>{
 const n=e.target.dataset?.u2fa;if(!n)return;
 if(u2faConfirme!==n){u2faConfirme=n;e.target.textContent='Confirmer';$('#umsg').textContent='Téléphone perdu ? '+n+' devra remettre la double authentification à sa prochaine connexion. Cliquez à nouveau pour confirmer.';return}
 u2faConfirme='';
 try{await api('POST','/api/utilisateurs/'+encodeURIComponent(n)+'/2fa-reinitialiser',{});$('#umsg').textContent='Double authentification retirée pour '+n+'.';chargerComptes()}
 catch(err){$('#umsg').textContent=err.message}
});
$('#ulist').addEventListener('click',async e=>{
 const n=e.target.dataset?.udel;if(!n)return;
 if(udelConfirme!==n){udelConfirme=n;e.target.textContent='Confirmer';$('#umsg').textContent='Cliquez à nouveau pour supprimer le compte '+n+'.';return}
 udelConfirme='';
 try{await api('DELETE','/api/utilisateurs/'+encodeURIComponent(n));$('#umsg').textContent='Compte '+n+' supprimé.';chargerComptes()}
 catch(err){$('#umsg').textContent=err.message}
});
$('#uform').addEventListener('submit',async e=>{
 e.preventDefault();
 const nom=$('#unom').value.trim().toLowerCase(),motDePasse=$('#upass').value;
 const body={role:$('#urole').value};if(motDePasse)body.motDePasse=motDePasse;
 try{await api('PUT','/api/utilisateurs/'+encodeURIComponent(nom),body);$('#upass').value='';$('#unom').value='';$('#umsg').textContent='Compte '+nom+' enregistré. Donnez-lui son mot de passe de vive voix.';chargerComptes()}
 catch(err){$('#umsg').textContent=err.message}
});

// ---- Connexion en deux étapes ----
let attente='';
function montrerLogin(){$('#sec').hidden=true;$('#login').hidden=false;etapeLogin(1);$('#lu').focus()}
function etapeLogin(n){
 $('#letape1').hidden=n!==1;$('#letape2').hidden=n!==2;$('#lretour').hidden=n!==2;
 $('#lbtn').textContent=n===1?'Se connecter':'Valider le code';
 $('#lu').required=n===1;$('#lp').required=n===1;
 if(n===2){$('#lc').value='';$('#lc').focus()}else attente='';
}
$('#lretour').addEventListener('click',()=>{$('#lerr').textContent='';etapeLogin(1)});
async function poster(url,body){
 const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),credentials:'same-origin'});
 const j=await r.json().catch(()=>({}));
 if(!r.ok){const e=new Error(j.erreur||'Erreur '+r.status);e.recommencer=j.recommencer;throw e}
 return j;
}
$('#lform').addEventListener('submit',async e=>{
 e.preventDefault();$('#lerr').textContent='';
 try{
  let j;
  if(!attente){
   j=await poster('/api/connexion',{utilisateur:$('#lu').value,motDePasse:$('#lp').value});
   $('#lp').value='';
   if(j.etape==='code'){attente=j.attente;etapeLogin(2);return}
  }else{
   j=await poster('/api/connexion/code',{attente,code:$('#lc').value});
   attente='';
  }
  $('#login').hidden=true;
  await demarrer(j.secoursUtilise?'Vous avez utilisé un code de secours : il ne servira plus. Pensez à en générer de nouveaux si vous n’en avez presque plus.':'');
 }catch(err){$('#lerr').textContent=err.message;rejouer($('#lform'),'secoue');if(err.recommencer)etapeLogin(1)}
});
async function deconnecter(){
 await fetch('/api/deconnexion',{method:'POST',credentials:'same-origin'}).catch(()=>{});
 moi={utilisateur:'',role:'lecteur'};$('#ulist').innerHTML='';docs=[];loaded=false;state={cur:blank(),dirty:false,saved:false};docsCur=[];renderForm();renderList();montrerLogin();
}
$('#logout').addEventListener('click',deconnecter);
$('#secsortir').addEventListener('click',deconnecter);

// Après connexion : si la double authentification est exigée mais pas encore en place, on la met en place d'abord.
let infoMoi={};
async function demarrer(note){
 const r=await fetch('/api/moi',{credentials:'same-origin'});
 if(!r.ok)return montrerLogin();
 infoMoi=await r.json();$('#login').hidden=true;
 if(infoMoi.doitActiver)return ouvrirSecurite(true);
 connecte(infoMoi);rafraichir();
 if(note)ouvrirSecurite(false,note);
}

// ---- Ma sécurité ----
const SEC=$('#seccorps');
function erreurSec(t){$('#secerr').textContent=t||''}
async function ouvrirSecurite(force,note){
 $('#sec').hidden=false;erreurSec('');
 $('#secfermer').hidden=force;$('#secsortir').hidden=!force;
 if(!infoMoi.deuxFacteurs)return preparer(force);
 SEC.innerHTML=`${note?`<p><b>${esc(note)}</b></p>`:''}<p><span class="badge on">Active</span> Votre compte demande un code de l’application à chaque connexion.</p>
 <p>Codes de secours restants : <b>${infoMoi.secoursRestants}</b> sur 10.</p>
 <h2>Nouveaux codes de secours</h2><form id="fsec"><label>Code de l’application<input id="csec" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required></label><button type="submit">Générer 10 nouveaux codes</button></form>
 <h2>Changer de téléphone ou désactiver</h2><p class="note">${infoMoi.obligatoire?'La double authentification est obligatoire : elle vous sera redemandée tout de suite après.':'Votre compte ne sera plus protégé que par le mot de passe.'}</p>
 <form id="fdes"><label>Mot de passe<input id="pdes" type="password" autocomplete="current-password" required></label><label>Code de l’application ou de secours<input id="cdes" autocomplete="one-time-code" maxlength="9" required></label><button type="submit">Désactiver</button></form>`;
 $('#fsec').addEventListener('submit',async e=>{e.preventDefault();erreurSec('');try{const j=await poster('/api/2fa/secours',{code:$('#csec').value});infoMoi.secoursRestants=10;montrerCodes(j.codesSecours,false)}catch(err){erreurSec(err.message)}});
 $('#fdes').addEventListener('submit',async e=>{e.preventDefault();erreurSec('');try{const j=await poster('/api/2fa/desactiver',{motDePasse:$('#pdes').value,code:$('#cdes').value});infoMoi.deuxFacteurs=false;infoMoi.doitActiver=j.doitActiver;preparer(j.doitActiver)}catch(err){erreurSec(err.message)}});
}
async function preparer(force){
 $('#secfermer').hidden=force;$('#secsortir').hidden=!force;
 SEC.innerHTML='<p>Préparation…</p>';
 let p;try{p=await poster('/api/2fa/preparer',{})}catch(err){SEC.innerHTML='';return erreurSec(err.message)}
 SEC.innerHTML=`${force?'<p><b>Avant de continuer, protégez votre compte.</b> Les fiches contiennent des pièces d’identité et des numéros Mobile Money : un mot de passe seul ne suffit pas.</p>':''}
 <ol><li>Installez sur votre téléphone une application d’authentification : Google Authenticator, Microsoft Authenticator ou Aegis.</li>
 <li>Dans l’application, ajoutez un compte et scannez ce code :</li></ol>
 <img class="qr" alt="QR code à scanner avec l’application d’authentification" src="${esc(p.qr)}">
 <p class="note">Pas de lecteur de QR code ? Saisissez cette clé à la main :</p><p class="secret">${esc(p.secret)}</p>
 <ol start="3"><li>Tapez le code à 6 chiffres que l’application affiche :</li></ol>
 <form id="fact"><label>Code<input id="cact" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required></label><button class="main" type="submit">Activer</button></form>`;
 $('#cact').focus();
 $('#fact').addEventListener('submit',async e=>{e.preventDefault();erreurSec('');try{const j=await poster('/api/2fa/activer',{code:$('#cact').value});infoMoi.deuxFacteurs=true;infoMoi.doitActiver=false;infoMoi.secoursRestants=10;montrerCodes(j.codesSecours,true)}catch(err){erreurSec(err.message)}});
}
function montrerCodes(codes,premier){
 $('#secfermer').hidden=true;$('#secsortir').hidden=true;
 SEC.innerHTML=`<p>${premier?'<span class="badge on">Activée</span> ':''}Voici vos <b>10 codes de secours</b>. Chacun sert une seule fois, si votre téléphone est perdu ou en panne. Ils ne seront plus affichés.</p>
 <ul class="codes">${codes.map(c=>`<li>${esc(c)}</li>`).join('')}</ul>
 <p class="note">Notez-les sur papier et rangez-les en lieu sûr, loin du téléphone. Ne les envoyez pas par message.</p>
 <div class="secbtns"><button type="button" id="ccopie">Copier</button><button class="main" type="button" id="cok">Je les ai notés</button></div>`;
 $('#ccopie').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(codes.join('\n'));erreurSec('Codes copiés. Collez-les dans un endroit sûr, puis effacez le presse-papiers.')}catch{erreurSec('Copie refusée : notez-les à la main.')}});
 $('#cok').addEventListener('click',()=>{$('#sec').hidden=true;if(!moi.utilisateur){connecte(infoMoi);rafraichir()}else ouvrirSecurite(false)});
}
$('#secfermer').addEventListener('click',()=>{$('#sec').hidden=true});
$('#mesec').addEventListener('click',async()=>{const r=await fetch('/api/moi',{credentials:'same-origin'});if(!r.ok)return montrerLogin();infoMoi=await r.json();ouvrirSecurite(false)});
addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#sec').hidden&&!$('#secfermer').hidden)$('#sec').hidden=true});

renderForm();animerFiche();renderList();
demarrer().catch(()=>montrerLogin());
}
