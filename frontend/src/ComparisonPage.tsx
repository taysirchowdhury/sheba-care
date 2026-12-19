import { useEffect, useState } from 'react';
import { messageFor, request, useResource, useStockRefresh, type Account } from './client';
import { medicineTitle, RxBadge, type CatalogProduct } from './MedicineCatalog';
import { taka } from './inventory-view';

type Stock = 'all' | 'in-stock' | 'out-of-stock';
type Sort = 'price-asc' | 'price-desc' | 'stock-desc' | 'area';
interface Criteria { area: string; stock: Stock; sort: Sort; selected: string[] }
interface Offer { _id: string; pharmacyId: string; productId: string; pharmacyName: string; area: string; address: string; pricePoisha: number; available: number; sellingUnit: string; comparable: boolean; prescriptionRequired: boolean; updatedAt: string | null }
interface Result { product: CatalogProduct; offers: Offer[]; total: number; areas: string[]; comparableInStock: number; lowestAvailablePricePoisha: number | null; missingSelected: number; page: number; pageSize: number; checkedAt: string }
const sortLabels: Record<Sort, string> = { 'price-asc':'Price: low to high', 'price-desc':'Price: high to low', 'stock-desc':'Stock: high to low', area:'Area' };
const stockLabels: Record<Stock, string> = { all:'All availability', 'in-stock':'In stock', 'out-of-stock':'Out of stock' };
const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Dhaka' });
const date = (value: string) => dateTime.format(new Date(value));
const makeQuery = (criteria: Criteria, page = 1) => new URLSearchParams({ area:criteria.area, stock:criteria.stock, sort:criteria.sort, selected:criteria.selected.join(','), page:String(page) });
function readCriteria(): Criteria {
  const q = new URLSearchParams(window.location.search);
  const stock = q.get('stock') as Stock, sort = q.get('sort') as Sort;
  return { area:(q.get('area') ?? '').slice(0,60), stock:Object.hasOwn(stockLabels,stock)?stock:'all', sort:Object.hasOwn(sortLabels,sort)?sort:'price-asc', selected:[...new Set((q.get('selected')??'').split(',').filter(id=>/^[a-f0-9]{24}$/.test(id)))].slice(0,20) };
}
function OfferCard({ offer, selected, onSelect, limit }: { offer: Offer; selected: boolean; onSelect: () => void; limit: boolean }) {
  return <article className="compare-offer">
    <div className="compare-pharmacy"><label className="compare-check"><input type="checkbox" checked={selected} disabled={!selected && limit} onChange={onSelect} aria-label={`Select ${offer.pharmacyName}`}/><span><strong>{offer.pharmacyName}</strong><small>{offer.area} · {offer.address}</small></span></label>
      <span className={`compare-tag ${offer.available ? 'available' : 'unavailable'}`}>{offer.available ? 'In stock' : 'Out of stock'}</span></div>
    <div className="compare-metrics"><div><small>Price per {offer.sellingUnit}</small><strong>{taka(offer.pricePoisha)}</strong></div><div><small>Sellable stock ({offer.sellingUnit})</small><strong>{offer.available}</strong></div></div>
    {!offer.comparable && <p className="compare-notice">Different selling unit — excluded from price and quantity rankings.</p>}
    {offer.prescriptionRequired && <RxBadge />}
    <div className="compare-footer"><small>Offer updated {offer.updatedAt ? date(offer.updatedAt) : '—'} (Dhaka)</small><a className="button secondary" href={`/pharmacies/${encodeURIComponent(offer.pharmacyId)}?product=${encodeURIComponent(offer.productId)}#pharmacy-offers`}>View pharmacy</a></div>
  </article>;
}
function ComparisonResults({ id, criteria, page, setPage, setArea, selection, toggle, shortlist, account }: { id:string; criteria:Criteria; page:number; setPage:(page:number)=>void; setArea:(area:string)=>void; selection:string[]; toggle:(id:string)=>void; shortlist:boolean; account:Account|null }) {
  const {data,loading,error,refresh} = useResource<Result>(`/catalog/products/${encodeURIComponent(id)}/comparison?${makeQuery(criteria,page)}`);
  useStockRefresh(refresh);
  const [saving,setSaving] = useState(false);
  const [notice,setNotice] = useState('');
  useEffect(()=>{setNotice('');},[selection]);
  useEffect(()=>{if(data && !loading && !error){const last=Math.max(1,Math.ceil(data.total/data.pageSize));if(page>last)setPage(last);}},[data,loading,error,page,setPage]);
  async function save() {
    setSaving(true);setNotice('');
    try { await request('/saved-comparisons',{body:{productId:id,criteria:{...criteria,selected:selection}}});setNotice('Comparison saved. Reopen it from My account.'); }
    catch(e){setNotice(messageFor(e));} finally {setSaving(false);}
  }
  if(error) return <section className="compare-block" role="alert"><h2>Current offers unavailable</h2><p>{error}</p><button className="button secondary" onClick={refresh}>Try again</button></section>;
  if(!data) return <section className="compare-block" role="status">Checking current offers…</section>;
  return <>
    <section className="compare-block">
      <div className="compare-title"><div><p className="eyebrow">{data.product.generic}</p><h2>{medicineTitle(data.product)}</h2><p>{data.product.form} · {data.product.packageLabel} · sold per {data.product.sellingUnit}</p>{data.product.prescriptionRequired && <RxBadge />}</div><a className="text-link" href={`/medicines/${id}`}>Product details</a></div>
      <div className="compare-summary"><div><small>Lowest available matching price</small><strong>{data.lowestAvailablePricePoisha===null?'—':taka(data.lowestAvailablePricePoisha)}</strong><small>per {data.product.sellingUnit}</small></div><div><small>Matching in-stock offers</small><strong>{data.comparableInStock}</strong></div><div><small>Offers matching filters</small><strong>{data.total}</strong></div></div>
      <div className="compare-footer"><span role="status">{loading?'Checking updated offers…':`Checked ${date(data.checkedAt)} (Dhaka)`}</span><button className="button secondary" onClick={refresh}>Refresh offers</button></div>
    </section>
    <section className="compare-block">
      <div className="compare-title"><label>Pharmacy area<select value={criteria.area} onChange={e=>setArea(e.target.value)}><option value="">All areas</option>{[...new Set([...data.areas,...(criteria.area?[criteria.area]:[])])].map(a=><option key={a} value={a}>{a}</option>)}</select></label>
        <div><strong>{selection.length} of 20 selected</strong><p>Save filters and selected offers, not old prices or stock.</p></div>
        {account?.role==='patient'?<button className="button" disabled={saving||loading} onClick={save}>{saving?'Saving…':'Save comparison'}</button>:!account?<a className="button secondary" href={`/login?returnTo=${encodeURIComponent(window.location.pathname+'?'+makeQuery({...criteria,selected:selection}))}`}>Sign in to save</a>:null}</div>
      {notice&&<p role="status">{notice} {notice.startsWith('Comparison saved')&&<a className="text-link" href="/saved-comparisons">Saved comparisons</a>}</p>}
      {shortlist && data.missingSelected>0 && <p className="compare-notice">{data.missingSelected} selected offer(s) are no longer public. Clear or revise the selection to save again.</p>}
    </section>
    <div className="compare-list" aria-busy={loading}>
      {data.offers.length ? data.offers.map(offer=><OfferCard key={offer._id} offer={offer} selected={selection.includes(offer._id)} onSelect={()=>toggle(offer._id)} limit={selection.length>=20}/>):<section className="compare-block"><h2>No matching offers</h2><p>Try another area, availability filter or clear the shortlist. Only verified participating pharmacies with published offers are shown.</p></section>}
    </div>
    <div className="compare-pages"><button className="button secondary" disabled={page<=1||loading} onClick={()=>setPage(page-1)}>Previous</button><span>Page {page} of {Math.max(1,Math.ceil(data.total/data.pageSize))}</span><button className="button secondary" disabled={page*data.pageSize>=data.total||loading} onClick={()=>setPage(page+1)}>Next</button></div>
  </>;
}
export function ComparisonPage({id,account}:{id:string;account:Account|null}) {
  const [criteria,setCriteria]=useState(readCriteria);
  const [shortlist,setShortlist]=useState(criteria.selected.length>0);
  const [page,setPage]=useState(1);
  const filter=(patch:Partial<Criteria>)=>{setCriteria(c=>({...c,...patch}));setPage(1);};
  const active={...criteria,selected:shortlist?criteria.selected:[]};
  const toggle=(offerId:string)=>{const selected=criteria.selected.includes(offerId)?criteria.selected.filter(x=>x!==offerId):[...criteria.selected,offerId].slice(0,20);setCriteria(current=>({...current,selected}));if(shortlist)setPage(1);if(!selected.length)setShortlist(false);};
  return <main id="main-content" className="comparison-page"><a className="text-link" href="/medicines">← Medicine catalog</a><div className="comparison-heading"><div><h1>Compare pharmacy offers</h1><p>Compare current prices and sellable stock for the exact medicine.</p></div>{account?.role==='patient'&&<a className="button secondary" href="/saved-comparisons">Saved comparisons</a>}</div>
    <div className="compare-controls"><label>Sort by<select value={criteria.sort} onChange={e=>filter({sort:e.target.value as Sort})}>{Object.entries(sortLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><label>Availability<select value={criteria.stock} onChange={e=>filter({stock:e.target.value as Stock})}>{Object.entries(stockLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><label className="compare-check"><input type="checkbox" disabled={!criteria.selected.length} checked={shortlist} onChange={e=>{setShortlist(e.target.checked);setPage(1);}}/>Selected only</label><button className="button secondary" onClick={()=>{setCriteria({area:'',sort:'price-asc',stock:'all',selected:[]});setShortlist(false);setPage(1);}}>Reset filters</button></div>
    <ComparisonResults key={makeQuery(active,page).toString()} id={id} criteria={active} page={page} setPage={setPage} setArea={area=>filter({area})} selection={criteria.selected} toggle={toggle} shortlist={shortlist} account={account}/>
  </main>;
}
interface Saved { _id:string; productId:string; product:CatalogProduct|null; criteria:Criteria; savedAt:string }
export function SavedComparisons() {
  const [page,setPage]=useState(1);
  return <main className="comparison-page" id="main-content"><a className="text-link" href="/account">← My account</a><div className="comparison-heading"><div><h1>Saved comparisons</h1><p>Reopen to check current prices and availability.</p></div><a className="button secondary" href="/medicines">Find medicine</a></div><SavedList key={page} page={page} setPage={setPage}/></main>;
}
function SavedList({page,setPage}:{page:number;setPage:(page:number)=>void}) {
  const {data,loading,error,refresh}=useResource<{comparisons:Saved[];hasMore:boolean}>(`/saved-comparisons?page=${page}`);
  const [busy,setBusy]=useState('');
  const [notice,setNotice]=useState('');
  async function remove(id:string) {setBusy(id);setNotice('');try{await request(`/saved-comparisons/${id}`,{method:'DELETE'});refresh();}catch(e){setNotice(messageFor(e));}finally{setBusy('');}}
  return <>{notice&&<p role="alert">{notice}</p>}{error?<section className="compare-block" role="alert">{error} <button className="button secondary" onClick={refresh}>Retry</button></section>:loading&&!data?<p role="status">Loading saved comparisons…</p>:!data?.comparisons.length?<section className="compare-block">No saved comparisons on this page.</section>:<div className="compare-list">{data.comparisons.map(row=><article className="compare-offer" key={row._id}><h2>{row.product?medicineTitle(row.product):'Medicine no longer available'}</h2>{row.product&&<p>{row.product.generic} · {row.product.form} · {row.product.packageLabel}</p>}<p>{row.criteria.area||'All areas'} · {stockLabels[row.criteria.stock]} · {sortLabels[row.criteria.sort]} · {row.criteria.selected.length?row.criteria.selected.length+' selected':'All offers'}</p><small>Saved {date(row.savedAt)} (Dhaka)</small><div className="compare-footer">{row.product?.active?<a className="button" href={`/medicines/${row.productId}/comparison?${makeQuery(row.criteria)}`}>Reopen comparison</a>:<span>Removed from catalog</span>}<button className="button secondary" disabled={!!busy||loading} onClick={()=>remove(row._id)}>Remove</button></div></article>)}</div>}<div className="compare-pages"><button className="button secondary" disabled={page<=1} onClick={()=>setPage(page-1)}>Previous</button><span>Page {page}</span><button className="button secondary" disabled={!data?.hasMore||loading} onClick={()=>setPage(page+1)}>Next</button></div></>;
}
