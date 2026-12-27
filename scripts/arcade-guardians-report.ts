import {Database} from 'bun:sqlite';
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {createPublicClient,decodeEventLog,isAddress,isHash,type Address,type Hex,type Log} from 'viem';
import {requireGiwaRpcUrl, giwaSepolia,MOCK_USDC} from '../packages/shared/src/index';
import {reconcileSettlementReceipt,throttledHttp} from '../packages/delegation/src/index';
import {ARCADE_PAY_TO,ARCADE_TICKET_AMOUNT} from '../packages/arcade/src/tickets';
import {guardianAbi} from '../packages/arcade/src/guardian-abi';
import {engagementRepository,type EngagementDatabase} from '../apps/web/src/arcade/engagement/repository';
import {engagementReport} from '../apps/web/src/arcade/engagement/report';
import {DAY_MS,seoulDay} from '../apps/web/src/arcade/engagement/model';

const MAX_SQL_BYTES=64*1_048_576,MAX_IMPORT_ROWS=500_000,MAX_PAYMENT_RECEIPTS=2_000,MAX_EXCLUDED_WALLETS=10_000,RAW_RETENTION_DAYS=35;
const FUNNEL_STAGES=['landing','arcade','practiced','connected','mint_started','outing_started','faucet_opened','faucet_musdc','faucet_eth'] as const;
const EXCLUSION_LABELS=['staff','canary','scripted'] as const;
const TABLES:Record<string,readonly string[]>={
    arcade_engagement_visitors:['hash','first_at','expires_at','last_at','session','session_at'],
    arcade_engagement_events:['id','visitor','session','owner','event','game','run_id','result','locale','at','day','trust'],
    arcade_engagement_daily:['day','event','trust','count'],
    arcade_engagement_sources:['visitor','source'],
};
const failure=(code:string)=>new Error(code);
type Coverage={status:'available'|'missing'|'invalid';reason:string|null};
/** day: the Seoul day of the payment's earliest seller ledger row; an unconfirmable payment has no block time, so the ledger decides its day. */
type Payment={hash:Hex;payer:Address;amount:string;day:string};
type OwnerDay={owner:string;day:string};
type ExclusionLabel=typeof EXCLUSION_LABELS[number];
/** Operator-supplied internal wallets (staff, canaries, scripted payers), keyed by lowercase address. Never printed. */
export type Exclusion={wallets:Map<string,ExclusionLabel>;sha256:string};
/** fromDay/toDay: inclusive Seoul days, both or neither; snapshotTakenAt: when the engagement snapshot was made, defaults to asOf. */
export type ReportOptions={engagementDb?:string;engagementSql?:string;sellerDb?:string;asOf?:number;chain?:boolean;collection?:Address;fromBlock?:bigint;toBlock?:bigint;
    fromDay?:string;toDay?:string;snapshotTakenAt?:number;exclude?:Exclusion};
export type ChainClient={
    getChainId():Promise<number>;
    getBlock(input:{blockTag:'safe'}|{blockNumber:bigint}):Promise<{number:bigint|null;hash:Hex|null;timestamp:bigint}>;
    getLogs(input:{address:Address;fromBlock:bigint;toBlock:bigint}):Promise<Log[]>;
    getTransactionReceipt(input:{hash:Hex}):Promise<{status:'success'|'reverted';blockNumber:bigint;blockHash:Hex;logs:Log[]}>;
};

/** Strict data-only SQL reader. Dump text is NEVER passed to Database.exec. */
function statements(sql:string):string[]{
    const rows:string[]=[];let value='',quoted=false;
    for(let i=0;i<sql.length;i++){
        const c=sql[i]!;
        if(c==="'"){
            value+=c;
            if(quoted&&sql[i+1]==="'"){value+="'";i++;}else quoted=!quoted;
        }else if(!quoted&&c==='-'&&sql[i+1]==='-'){
            while(i<sql.length&&sql[i]!=='\n')i++;value+=' ';
        }else if(!quoted&&c==='/'&&sql[i+1]==='*'){
            const end=sql.indexOf('*/',i+2);if(end<0)throw failure('invalid_sql_export');i=end+1;value+=' ';
        }else if(!quoted&&c===';'){if(value.trim())rows.push(value.trim());value='';}
        else value+=c;
    }
    if(quoted||value.trim())throw failure('invalid_sql_export');
    return rows;
}
function literals(text:string,limit:number):(string|number|null)[][]{
    let i=0;const rows:(string|number|null)[][]=[];
    const space=()=>{while(/\s/.test(text[i]??'')&&i<text.length)i++;};
    while(i<text.length){
        space();if(text[i++]!=='(')throw failure('invalid_sql_export');const row:(string|number|null)[]=[];
        for(;;){
            space();let value:string|number|null;
            if(text[i]==="'"){
                i++;let str='',closed=false;
                while(i<text.length){const c=text[i++]!;if(c==="'"){if(text[i]==="'"){str+="'";i++;}else{closed=true;break;}}else str+=c;}
                if(!closed)throw failure('invalid_sql_export');value=str;
            }else{
                const match=/^(NULL|-?(?:0|[1-9][0-9]*))(?=\s*[,\)])/i.exec(text.slice(i));
                if(!match)throw failure('invalid_sql_export');i+=match[0].length;value=match[1]!.toUpperCase()==='NULL'?null:Number(match[1]);
                if(value!==null&&!Number.isSafeInteger(value))throw failure('invalid_sql_export');
            }
            row.push(value);space();const c=text[i++];if(c===')')break;if(c!==',')throw failure('invalid_sql_export');
        }
        if(rows.length>=limit)throw failure('invalid_export_size');
        rows.push(row);space();if(i===text.length)break;if(text[i++]!==',')throw failure('invalid_sql_export');
        space();if(i===text.length)throw failure('invalid_sql_export');
    }
    return rows;
}
export function importEngagementSql(sql:string):Database{
    if(Buffer.byteLength(sql,'utf8')>MAX_SQL_BYTES)throw failure('export_too_large');
    const db=new Database(':memory:');
    try{
        db.exec(readFileSync(new URL('../apps/web/src/arcade/engagement/schema.sql',import.meta.url),'utf8'));
        db.exec('DROP TRIGGER arcade_engagement_count');
        let count=0;
        db.transaction(()=>{
            for(const statement of statements(sql)){
                if(/^(?:BEGIN TRANSACTION|COMMIT|PRAGMA (?:defer_foreign_keys|foreign_keys)\s*=\s*(?:ON|OFF|TRUE|FALSE|0|1))$/i.test(statement))continue;
                const m=/^INSERT INTO\s+(?:"([a-z_]+)"|`([a-z_]+)`|([a-z_]+))\s*(?:\(([^)]+)\))?\s+VALUES\s*([\s\S]+)$/i.exec(statement);
                if(!m)throw failure('data_only_export_required');
                const table=m[1]??m[2]??m[3]!,expected=TABLES[table];if(!expected)throw failure('unexpected_export_table');
                const columns=m[4]?m[4].split(',').map(c=>c.trim().replace(/^["`]|["`]$/g,'')):[...expected];
                if(columns.length!==expected.length||new Set(columns).size!==expected.length||columns.some(c=>!expected.includes(c)))throw failure('invalid_export_columns');
                const insert=db.query(`INSERT INTO "${table}" (${columns.map(c=>'"'+c+'"').join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
                for(const row of literals(m[5]!,MAX_IMPORT_ROWS-count)){
                    if(++count>MAX_IMPORT_ROWS||row.length!==columns.length)throw failure('invalid_export_size');
                    insert.run(...row);
                }
            }
        })();
        db.exec('PRAGMA query_only=ON');return db;
    }catch(e){db.close();throw e;}
}
function readDb(path:string):Database{const db=new Database(path,{readonly:true,strict:true});db.exec('BEGIN');return db;}
function adapter(db:Database):EngagementDatabase{
    const prepare=(sql:string,args:unknown[]=[]):unknown=>({
        bind:(...values:unknown[])=>prepare(sql,values),
        first:async()=>db.query(sql).get(...args as (string|number|null)[]),
        all:async()=>({results:db.query(sql).all(...args as (string|number|null)[])}),
        run:async()=>{throw failure('report_write_refused');},
    });
    return {prepare,batch:async()=>{throw failure('report_write_refused');}} as unknown as EngagementDatabase;
}
function inWindow<T extends {day:string}>(rows:T[],since:string,today:string){return rows.filter(r=>r.day>=since&&r.day<=today);}
function rate(returned:number,eligible:number){return {returned:eligible?returned:null,eligible,rate:eligible?returned/eligible:null};}
const dayStart=(day:string)=>Date.parse(day+'T00:00:00+09:00');
const isDay=(day:string)=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(dayStart(day))&&seoulDay(dayStart(day))===day;
/** Both days or neither; from ≤ to ≤ the as-of Seoul day. */
function checkRange(fromDay:string|undefined,toDay:string|undefined,asOf:number){
    if(fromDay===undefined&&toDay===undefined)return;
    if(fromDay===undefined||toDay===undefined||!isDay(fromDay)||!isDay(toDay)||fromDay>toDay)throw failure('invalid_date_range');
    if(toDay>seoulDay(asOf))throw failure('date_range_after_cutoff');
}
export function readExclusionFile(path:string):Exclusion{
    try{
        if(statSync(path).size>MAX_SQL_BYTES)throw failure('invalid_exclusion_file');
        const bytes=readFileSync(path),list=(JSON.parse(bytes.toString('utf8')) as {wallets?:unknown}|null)?.wallets;
        if(!Array.isArray(list)||list.length>MAX_EXCLUDED_WALLETS)throw failure('invalid_exclusion_file');
        const wallets=new Map<string,ExclusionLabel>();
        for(const entry of list){
            const {address,label}=(entry??{}) as {address?:unknown;label?:unknown};
            if(typeof address!=='string'||!isAddress(address)||!EXCLUSION_LABELS.includes(label as ExclusionLabel))throw failure('invalid_exclusion_file');
            wallets.set(address.toLowerCase(),label as ExclusionLabel);
        }
        return {wallets,sha256:createHash('sha256').update(bytes).digest('hex')};
    }catch{throw failure('invalid_exclusion_file');}
}
const listedIn=(listed:Map<string,unknown>|undefined,wallet:unknown)=>!!listed&&typeof wallet==='string'&&listed.has(wallet.toLowerCase());
/** In-memory copy of the raw tables, events bounded to day ≤ through and filtered by keep; the repository queries then run unchanged on it. */
function boundedCopy(db:Database,through:string,keep:(row:Record<string,string|number|null>)=>boolean){
    const copy=new Database(':memory:');
    copy.exec(readFileSync(new URL('../apps/web/src/arcade/engagement/schema.sql',import.meta.url),'utf8'));
    copy.exec('DROP TRIGGER arcade_engagement_count');
    const fill=(table:string,rows:Record<string,string|number|null>[])=>{
        const columns=TABLES[table]!,insert=copy.query(`INSERT INTO "${table}" (${columns.map(c=>'"'+c+'"').join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
        for(const row of rows)insert.run(...columns.map(c=>row[c]??null));
    };
    copy.transaction(()=>{
        fill('arcade_engagement_visitors',db.query<Record<string,string|number|null>,[]>('SELECT * FROM arcade_engagement_visitors').all());
        fill('arcade_engagement_sources',db.query<Record<string,string|number|null>,[]>('SELECT * FROM arcade_engagement_sources').all());
        fill('arcade_engagement_events',db.query<Record<string,string|number|null>,[string]>('SELECT * FROM arcade_engagement_events WHERE day<=?').all(through).filter(keep));
    })();
    copy.exec('PRAGMA query_only=ON');return copy;
}
/** The report's dates. Without a range or snapshot time these reproduce the fixed 29-day window ending at the cutoff. */
type Window={now:number;since:string;through:string;start:number;end:number;throughPartial:boolean;ranged:boolean;extended:boolean;
    snapshotTakenAt:number;retainedFrom:string;repeatFrom:string};
function reportWindow(options:ReportOptions,now:number):Window{
    checkRange(options.fromDay,options.toDay,now);
    const snapshotTakenAt=options.snapshotTakenAt??now;if(!Number.isSafeInteger(snapshotTakenAt)||snapshotTakenAt<now)throw failure('invalid_snapshot_time');
    const since=options.fromDay??seoulDay(now-28*DAY_MS),through=options.toDay??seoulDay(now);
    // First Seoul day starting at or after the oldest instant cleanup can have kept; the day containing that instant may be partly deleted.
    const edge=snapshotTakenAt-RAW_RETENTION_DAYS*DAY_MS,edgeDay=seoulDay(edge),retainedFrom=dayStart(edgeDay)>=edge?edgeDay:seoulDay(dayStart(edgeDay)+DAY_MS);
    return {now,since,through,start:dayStart(since),end:Math.min(now,dayStart(through)+DAY_MS-1),throughPartial:through===seoulDay(now),ranged:options.fromDay!==undefined,
        extended:options.fromDay!==undefined||options.snapshotTakenAt!==undefined||options.exclude!==undefined,
        snapshotTakenAt,retainedFrom,repeatFrom:seoulDay(dayStart(through)-6*DAY_MS)};
}

type EngagementExclusion={engagementOwners:number;engagementBrowsers:number;engagementEvents:number};
/** Range, snapshot-time or exclusion mode: raw coverage is declared from the snapshot time and every raw metric is recounted on a bounded, filtered copy. */
async function extendedEngagement(db:Database,options:ReportOptions,w:Window,max:number|null){
    const listed=options.exclude?.wallets,rawCoverage:'retained'|'expired'=w.since>=w.retainedFrom?'retained':'expired';
    const internalBrowsers=new Set<string>(),matchedOwners=new Set<string>();
    if(listed?.size)for(const r of db.query<{visitor:string;owner:string},[]>('SELECT DISTINCT visitor,lower(owner) AS owner FROM arcade_engagement_events WHERE owner IS NOT NULL').all())
        if(listed.has(r.owner)){internalBrowsers.add(r.visitor);matchedOwners.add(r.owner);}
    let removedEvents=0;
    // Browser metrics drop every browser that ever signed in with a listed wallet; owner metrics drop only the listed wallets' own events.
    const browsers=boundedCopy(db,w.through,r=>{const keep=!internalBrowsers.has(String(r.visitor));if(!keep&&String(r.day)>=w.since)removedEvents++;return keep;});
    const owners=listed?.size?boundedCopy(db,w.through,r=>!listedIn(listed,r.owner)):browsers;
    try{
        const earliest=db.query<{at:number|null},[]>('SELECT MIN(at) AS at FROM arcade_engagement_events').get()!.at;
        const totals=(await engagementRepository(adapter(db)).totals(w.since)).filter(r=>r.day<=w.through);
        const base=await engagementReport(engagementRepository(adapter(browsers)),w.now);
        const sourceCoverage={snapshotTakenAt:new Date(w.snapshotTakenAt).toISOString(),retainedFrom:w.retainedFrom,rawCoverage,snapshotCutoff:new Date(w.now).toISOString(),
            latestObservedEventAt:max===null?null:new Date(max).toISOString(),earliestObservedEventAt:earliest===null?null:new Date(earliest).toISOString(),
            cutoffDeclaredByOperator:true,collectionUptimeDeclaredByOperator:true};
        const common={generatedAt:base.generatedAt,timezone:base.timezone,observationWindow:{since:w.since,through:w.through,todayPartial:w.throughPartial},definitions:base.definitions,totals,sourceCoverage,
            caveats:['Browser IDs and wallets do not identify unique people.','A supplied snapshot must cover the declared cutoff; inactivity alone cannot prove collection uptime.']};
        const exclusion:EngagementExclusion={engagementOwners:matchedOwners.size,engagementBrowsers:internalBrowsers.size,engagementEvents:removedEvents};
        const repo=engagementRepository(adapter(browsers)),[browserDaily,cohortRows,bySource,studio]=await Promise.all([repo.daily(w.since),repo.cohorts(w.since),repo.funnel(w.since),repo.studio(w.since)]);
        const ownerDaily=owners===browsers?browserDaily:await engagementRepository(adapter(owners)).daily(w.since);
        const days=new Map(browserDaily.map(d=>[d.day,{...d}]));
        for(const d of ownerDaily){
            const row=days.get(d.day)??{day:d.day,browser_visitors:0,browser_dau:0,owner_dau:0,practice_opened:0,practice_completed:0,profile_authenticated:0};
            days.set(d.day,{...row,owner_dau:d.owner_dau,profile_authenticated:d.profile_authenticated});
        }
        for(const [day,row] of days)if(!ownerDaily.some(d=>d.day===day))days.set(day,{...row,owner_dau:0,profile_authenticated:0});
        // A target day is mature only once it has fully ended before the cutoff and lies inside the range, so nothing after the range decides it.
        const mature=(day:string,offset:number)=>{const target=seoulDay(dayStart(day)+offset*DAY_MS);return target<seoulDay(w.now)&&target<=w.through;};
        const cohorts=cohortRows.map(row=>({day:row.day,visitors:row.visitors,authenticated:row.authenticated,
            d1:{mature:mature(row.day,1),returned:mature(row.day,1)?row.returned_d1:null,rate:mature(row.day,1)?row.returned_d1/row.visitors:null},
            d7:{mature:mature(row.day,7),returned:mature(row.day,7)?row.returned_d7:null,rate:mature(row.day,7)?row.returned_d7/row.visitors:null}}));
        const retention=(name:'d1'|'d7')=>{
            const ready=cohorts.filter(r=>r[name].mature);
            return {...rate(ready.reduce((n,r)=>n+(r[name].returned??0),0),ready.reduce((n,r)=>n+r.visitors,0)),immatureVisitors:cohorts.filter(r=>!r[name].mature).reduce((n,r)=>n+r.visitors,0)};
        };
        const total=Object.fromEntries(FUNNEL_STAGES.map(stage=>[stage,bySource.reduce((n,row)=>n+row[stage],0)]));
        const report={...common,daily:[...days.values()].sort((a,b)=>a.day.localeCompare(b.day)),cohorts,matureRetention:{d1:retention('d1'),d7:retention('d7')},
            funnel:{since:w.since,bySource,total},studio};
        if(rawCoverage==='retained')return {report,rawCoverage,exclusion};
        // Expired raw history is unknown, never zero. Typed as the retained shape so callers keep one report type; the JSON carries the nulls and the reason.
        return {report:{...common,daily:null,cohorts:null,matureRetention:null,funnel:null,studio:null,rawEventsUnavailableReason:'raw_events_expired'} as unknown as typeof report,rawCoverage,exclusion};
    }finally{browsers.close();if(owners!==browsers)owners.close();}
}
async function engagement(options:ReportOptions,w:Window){
    const now=w.now,since=w.since,today=w.through;
    const missing={coverage:{status:'missing',reason:'engagement_source_not_supplied'} as Coverage,report:null,operators:[] as OwnerDay[],rawCoverage:null,exclusion:null};
    if(!options.engagementDb&&!options.engagementSql)return missing;
    let db:Database|undefined;
    try{
        if(options.engagementDb&&options.engagementSql)throw failure('ambiguous_engagement_source');
        if(options.engagementSql){
            if(statSync(options.engagementSql).size>MAX_SQL_BYTES)throw failure('export_too_large');
            db=importEngagementSql(readFileSync(options.engagementSql,'utf8'));
        }else db=readDb(options.engagementDb!);
        const max=db.query<{at:number|null},[]>('SELECT MAX(at) AS at FROM arcade_engagement_events').get()!.at;
        if(max!==null&&max>now)throw failure('snapshot_after_cutoff');
        if(w.extended){
            const listed=options.exclude?.wallets,extended=await extendedEngagement(db,options,w,max);
            const operators=db.query<OwnerDay,[string,string]>(`SELECT DISTINCT lower(owner) AS owner,day FROM arcade_engagement_events
                WHERE owner IS NOT NULL AND event IN ('operator_action','mint_started','outing_started') AND trust='client_reported' AND day>=? AND day<=?`).all(w.repeatFrom,w.through).filter(r=>!listedIn(listed,r.owner));
            return {coverage:{status:'available',reason:null} as Coverage,...extended,operators};
        }
        const report=await engagementReport(engagementRepository(adapter(db)),now);
        const rows=inWindow(report.cohorts,since,today),daily=inWindow(report.daily,since,today);
        const retention=(name:'d1'|'d7')=>{
            const mature=rows.filter(r=>r[name].mature);
            return {...rate(mature.reduce((n,r)=>n+(r[name].returned??0),0),mature.reduce((n,r)=>n+r.visitors,0)),immatureVisitors:rows.filter(r=>!r[name].mature).reduce((n,r)=>n+r.visitors,0)};
        };
        const operators=db.query<OwnerDay,[string,string]>(`SELECT DISTINCT lower(owner) AS owner,day FROM arcade_engagement_events
            WHERE owner IS NOT NULL AND event IN ('operator_action','mint_started','outing_started') AND trust='client_reported' AND day>=? AND day<=?`).all(seoulDay(now-6*DAY_MS),today);
        return {coverage:{status:'available',reason:null} as Coverage,report:{...report,daily,cohorts:rows,matureRetention:{d1:retention('d1'),d7:retention('d7')},
            sourceCoverage:{rawRetentionDays:35,completeLookbackDays:28,snapshotCutoff:new Date(now).toISOString(),latestObservedEventAt:max===null?null:new Date(max).toISOString(),cutoffDeclaredByOperator:true},
            caveats:['Browser IDs and wallets do not identify unique people.','A supplied snapshot must cover the declared cutoff; inactivity alone cannot prove collection uptime.']},operators,
            rawCoverage:'retained' as const,exclusion:null};
    }catch{return {coverage:{status:'invalid',reason:'engagement_source_invalid_or_outside_cutoff'} as Coverage,report:null,operators:[] as OwnerDay[],rawCoverage:null,exclusion:null};}
    finally{db?.close();}
}
type SellerExclusion={sellerActors:number;sellerPayers:number;completedAdmissions:number;paidOrders:number;paymentTransactions:number};
function seller(path:string|undefined,start:number,now:number,listed?:Map<string,unknown>){
    const missing={coverage:{status:'missing',reason:'seller_source_not_supplied'} as Coverage,report:null,payments:[] as Payment[],excludedPayments:[] as Payment[],owners:[] as OwnerDay[],exclusion:null};
    if(!path)return missing;
    let db:Database|undefined;
    try{
        db=readDb(path);
        const sizes=db.query<{results:number;orders:number},[number,number,number,number]>("SELECT (SELECT COUNT(*) FROM arcade_guardian_results WHERE created_at>=? AND created_at<=?) AS results,(SELECT COUNT(*) FROM orders WHERE seller_slug='mapae-arcade' AND created_at>=? AND created_at<=?) AS orders").get(start,now,start,now)!;
        if(sizes.results>MAX_IMPORT_ROWS||sizes.orders>MAX_IMPORT_ROWS)throw failure('report_row_limit');
        const allCompleted=db.query<{owner:string;day:string;payment:string},[number,number]>(`SELECT actor AS owner,
            date(created_at/1000,'unixepoch','+9 hours') AS day,payment_tx AS payment FROM arcade_guardian_results WHERE created_at>=? AND created_at<=?`).all(start,now);
        const allOrders=db.query<{hash:string;payer:string;amount:string;day:string},[number,number]>(`SELECT tx_hash AS hash,payer,amount_base AS amount,
            date(created_at/1000,'unixepoch','+9 hours') AS day FROM orders
            WHERE seller_slug='mapae-arcade' AND status='paid' AND created_at>=? AND created_at<=?`).all(start,now);
        // Every row is validated before listed internal actors and payers are dropped.
        for(const r of allCompleted)if(!isAddress(r.owner)||!isHash(r.payment))throw failure('invalid_seller_result');
        const completed=allCompleted.filter(r=>!listedIn(listed,r.owner)),orders=allOrders.filter(o=>!listedIn(listed,o.payer));
        const payments=new Map<string,Payment>(),allPayments=new Map<string,Payment>();
        for(const o of allOrders){
            if(!isHash(o.hash)||!isAddress(o.payer)||o.amount!==ARCADE_TICKET_AMOUNT.toString())throw failure('invalid_seller_payment');
            const hash=o.hash.toLowerCase() as Hex,previous=allPayments.get(hash);
            if(previous&&previous.payer.toLowerCase()!==o.payer.toLowerCase())throw failure('conflicting_seller_payment');
            allPayments.set(hash,{hash,payer:o.payer,amount:o.amount,day:previous&&previous.day<o.day?previous.day:o.day});
        }
        for(const o of orders){
            if(!isHash(o.hash)||!isAddress(o.payer)||o.amount!==ARCADE_TICKET_AMOUNT.toString())throw failure('invalid_seller_payment');
            const hash=o.hash.toLowerCase() as Hex,previous=payments.get(hash);
            if(previous&&previous.payer.toLowerCase()!==o.payer.toLowerCase())throw failure('conflicting_seller_payment');
            payments.set(hash,{hash,payer:o.payer,amount:o.amount,day:previous&&previous.day<o.day?previous.day:o.day});
        }
        const completedPayments=new Set(completed.map(r=>r.payment.toLowerCase()));
        // chainVerifiedPayerWallets is filled in by guardiansReport from chain receipts; without chain verification it stays unknown.
        const days=new Map<string,{day:string;autonomousOwnerWallets:number;chainVerifiedPayerWallets:number|null;completedAdmissions:number}>();
        for(const day of new Set(completed.map(r=>r.day))){
            const rows=completed.filter(r=>r.day===day);days.set(day,{day,autonomousOwnerWallets:new Set(rows.map(r=>r.owner.toLowerCase())).size,chainVerifiedPayerWallets:null,completedAdmissions:rows.length});
        }
        // A day with payments but no completed admission still needs its payer count.
        for(const p of payments.values())if(!days.has(p.day))days.set(p.day,{day:p.day,autonomousOwnerWallets:0,chainVerifiedPayerWallets:null,completedAdmissions:0});
        return {coverage:{status:'available',reason:null} as Coverage,report:{
            completedAdmissions:completed.length,autonomousOwnerWallets:new Set(completed.map(r=>r.owner.toLowerCase())).size,
            completedAdmissionPaymentTransactions:new Set(completed.map(r=>r.payment.toLowerCase())).size,
            sellerReportedPaidOrders:orders.length,sellerReportedPaidTransactions:payments.size,
            paidTransactionsWithoutCompletedResult:[...payments.keys()].filter(h=>!completedPayments.has(h)).length,
            testTokenPaidVolumeBaseUnits:(BigInt(payments.size)*ARCADE_TICKET_AMOUNT).toString(),testTokenSymbol:'mUSDC',isRevenue:false,
            daily:[...days.values()].sort((a,b)=>a.day.localeCompare(b.day)),
            caveats:['Owner activity here is autonomous execution, not human DAU.','Seller paid receipts are ledger evidence; optional chain verification separately proves safe canonical transactions.'],
        },payments:[...payments.values()],excludedPayments:[...allPayments.values()].filter(p=>!payments.has(p.hash)),owners:completed.map(r=>({owner:r.owner.toLowerCase(),day:r.day})),
        exclusion:listed?{sellerActors:new Set(allCompleted.filter(r=>listedIn(listed,r.owner)).map(r=>r.owner.toLowerCase())).size,
            sellerPayers:new Set(allOrders.filter(o=>listedIn(listed,o.payer)).map(o=>o.payer.toLowerCase())).size,completedAdmissions:allCompleted.length-completed.length,
            paidOrders:allOrders.length-orders.length,paymentTransactions:allPayments.size-payments.size} as SellerExclusion:null};
    }catch{return {coverage:{status:'invalid',reason:'seller_schema_or_records_unavailable'} as Coverage,report:null,payments:[] as Payment[],excludedPayments:[] as Payment[],owners:[] as OwnerDay[],exclusion:null};}
    finally{db?.close();}
}

export async function chainActivity(options:ReportOptions,payments:Payment[],paymentSourceAvailable:boolean,start:number,now:number,client:ChainClient,excludedPayments:Payment[]=[]){
    const minted=new Set<string>(),revealed=new Set<string>(),claims=new Set<string>(),paid=new Set<string>(),all=new Set<string>(),tokens=new Set<string>(),actors=new Set<string>();
    // Exclusion bookkeeping: tokens requested anywhere in the scanned blocks (any date), those requested by a listed owner, and what was dropped.
    const listed=options.exclude?.wallets,requestedTokens=new Set<string>(),internalTokens=new Set<string>(),unfiltered=new Set<string>(),unattributed=new Set<string>();
    const removed={mint:new Set<string>(),rerequest:new Set<string>(),reveal:new Set<string>(),claim:new Set<string>()},matched={mint:new Set<string>(),rerequest:new Set<string>(),claim:new Set<string>()};
    let safeHead:bigint|null=null,scannedThrough:bigint|null=null,rangeComplete=false,paymentComplete=paymentSourceAvailable,excludedComplete=true;
    // Ledger day → payers whose payment passed the receipt and safe-head checks; null once any payment of that day fails. Null overall when payments were not checked.
    let payersByDay:Map<string,Set<string>|null>|null=null;
    const reasons:string[]=[];
    const count=()=>({mintTransactions:minted.size,mintedTokens:tokens.size,revealTransactions:revealed.size,claimTransactions:claims.size,claimActorWallets:actors.size,paymentTransactions:paymentSourceAvailable?paid.size:null,distinctTransactions:paymentSourceAvailable?all.size:null});
    try{
        if(!options.collection||!isAddress(options.collection)||options.fromBlock===undefined||options.toBlock===undefined||
            options.fromBlock<0n||options.toBlock<options.fromBlock||options.toBlock-options.fromBlock>=1_000_000n)throw failure('invalid_bounded_chain_range');
        if(await client.getChainId()!==91342)throw failure('wrong_chain');
        const safe=await client.getBlock({blockTag:'safe'});if(safe.number===null)throw failure('safe_head_unavailable');safeHead=safe.number;
        const end=options.toBlock<safeHead?options.toBlock:safeHead;
        if(options.toBlock>safeHead)reasons.push('requested_range_extends_past_safe_head');
        const blocks=new Map<bigint,{number:bigint|null;hash:Hex|null;timestamp:bigint}>();
        const block=async(number:bigint)=>{let b=blocks.get(number);if(!b){b=await client.getBlock({blockNumber:number});blocks.set(number,b);}return b;};
        for(let from=options.fromBlock;from<=end;from+=2000n){
            const to=from+1999n<end?from+1999n:end;
            const logs=await client.getLogs({address:options.collection,fromBlock:from,toBlock:to});
            if(logs.length>20_000)throw failure('chain_log_limit');
            for(const log of logs){
                if(log.removed||log.blockNumber===null||log.blockHash===null||log.transactionHash===null||log.address.toLowerCase()!==options.collection.toLowerCase())throw failure('invalid_chain_log');
                const b=await block(log.blockNumber);
                if(log.blockNumber<from||log.blockNumber>to||b.hash?.toLowerCase()!==log.blockHash.toLowerCase())throw failure('noncanonical_chain_log');
                const at=Number(b.timestamp)*1000,inRange=at>=start&&at<=now;if(!inRange&&!listed)continue;
                let decoded:ReturnType<typeof decodeEventLog>;
                // Out of range, a log only feeds attribution and never fails the scan, as before.
                try{decoded=decodeEventLog({abi:guardianAbi,data:log.data,topics:log.topics});}catch{if(!inRange)continue;throw failure('undecodable_collection_log');}
                const hash=`91342:${log.transactionHash.toLowerCase()}`,args=decoded.args as Record<string,unknown>;
                const internalOwner=listedIn(listed,args.owner);
                if(decoded.eventName==='MintRequested'||decoded.eventName==='BirthRerequested'){
                    requestedTokens.add(String(args.tokenId));if(internalOwner)internalTokens.add(String(args.tokenId));
                }
                if(!inRange)continue;
                if(decoded.eventName==='MintRequested'||decoded.eventName==='BirthRerequested'||decoded.eventName==='BirthRevealed'||decoded.eventName==='ResultClaimed')unfiltered.add(hash);
                if(decoded.eventName==='MintRequested'){
                    if(internalOwner){removed.mint.add(hash);matched.mint.add(String(args.owner).toLowerCase());}
                    else{minted.add(hash);tokens.add(String(args.tokenId));all.add(hash);}
                }else if(decoded.eventName==='BirthRerequested'){ // a re-request after an oracle change is not a mint
                    if(internalOwner){removed.rerequest.add(hash);matched.rerequest.add(String(args.owner).toLowerCase());}else all.add(hash);
                }else if(decoded.eventName==='BirthRevealed'){
                    // A reveal carries no owner: it follows its token's request, and one whose request lies before --from-block stays as residual.
                    if(listed&&internalTokens.has(String(args.tokenId)))removed.reveal.add(hash);
                    else{if(!requestedTokens.has(String(args.tokenId)))unattributed.add(hash);revealed.add(hash);all.add(hash);}
                }else if(decoded.eventName==='ResultClaimed'){
                    if(listedIn(listed,args.actor)){removed.claim.add(hash);matched.claim.add(String(args.actor).toLowerCase());}
                    else{claims.add(hash);actors.add(String(args.actor).toLowerCase());all.add(hash);}
                }
            }
            scannedThrough=to;
        }
        rangeComplete=scannedThrough===options.toBlock;
        if(!paymentSourceAvailable)reasons.push('payment_source_missing');
        // A confirmed payment inside the date range yields its (chainId, hash) key; one outside it yields null.
        const confirm=async(p:Payment)=>{
            const r=await client.getTransactionReceipt({hash:p.hash});
            if(r.status!=='success'||r.blockNumber>safeHead!||reconcileSettlementReceipt({logs:r.logs,asset:MOCK_USDC.address,payer:p.payer,payTo:ARCADE_PAY_TO,amount:BigInt(p.amount)}).length)throw failure('unconfirmed_payment');
            const b=await block(r.blockNumber);if(b.hash?.toLowerCase()!==r.blockHash.toLowerCase())throw failure('orphan_payment');
            const at=Number(b.timestamp)*1000;return at<start||at>now?null:`91342:${p.hash.toLowerCase()}`;
        };
        if(payments.length>MAX_PAYMENT_RECEIPTS){paymentComplete=false;reasons.push('payment_receipt_limit');}
        else{
            const byDay=new Map<string,Set<string>|null>();
            for(const p of payments){
                if(!byDay.has(p.day))byDay.set(p.day,new Set());
                // A confirmed payment counts for its ledger day even when its block falls outside the date range.
                try{const hash=await confirm(p);if(hash){paid.add(hash);all.add(hash);unfiltered.add(hash);}byDay.get(p.day)?.add(p.payer.toLowerCase());}
                catch{paymentComplete=false;reasons.push('payment_unconfirmed');byDay.set(p.day,null);}
            }
            payersByDay=byDay;
        }
        // Listed payers' payments are confirmed the same way but feed only the pre-filter union, so the removed union is exact.
        if(payments.length+excludedPayments.length>MAX_PAYMENT_RECEIPTS)excludedComplete=false;
        else for(const p of excludedPayments){
            try{const hash=await confirm(p);if(hash)unfiltered.add(hash);}catch{excludedComplete=false;}
        }
    }catch{reasons.push('chain_scan_unavailable_or_invalid');}
    const complete=rangeComplete&&paymentComplete;
    // Before minus after filtering; unknown unless both unions are complete.
    const removedUnion=complete&&excludedComplete?[...unfiltered].filter(h=>!all.has(h)).length:null;
    const exclusion=listed?{matched:{chainMintOwners:matched.mint.size,chainRerequestOwners:matched.rerequest.size,chainClaimActors:matched.claim.size},
        removed:{mintTransactions:removed.mint.size,rerequestTransactions:removed.rerequest.size,revealTransactions:removed.reveal.size,claimTransactions:removed.claim.size,distinctTransactions:removedUnion},
        residual:{unattributedRevealTransactions:unattributed.size}}:null;
    return {exclusion,payersByDay,coverage:{status:complete?'complete':'incomplete',chainId:91342,safeHead:safeHead?.toString()??null,
        requestedFrom:options.fromBlock?.toString()??null,requestedTo:options.toBlock?.toString()??null,scannedThrough:scannedThrough?.toString()??null,
        rangeComplete,paymentComplete,reasons:[...new Set(reasons)],rangeDeclaredByOperator:true},
        observedConfirmed:count(),completeCounts:complete?count():null,
        caveats:['Only the explicitly requested collection block range and supplied seller payment journal are observed.','Confirmations use canonical blocks at or below GIWA safe head; synthetic fixtures are not adoption.','Union deduplicates (chainId, transaction hash); category counts may overlap. Entropy reveal transactions are identified separately.']};
}

export async function guardiansReport(options:ReportOptions,client?:ChainClient){
    const now=options.asOf??Date.now();if(!Number.isSafeInteger(now)||now<0)throw failure('invalid_cutoff');
    const w=reportWindow(options,now),{since,start,end}=w,listed=options.exclude?.wallets;
    const human=await engagement(options,w),agent=seller(options.sellerDb,start,end,listed);
    // The repeat window is the last seven days of the range, fixed by `through` alone, so its admissions may precede `since`.
    const repeatAgent=w.ranged?seller(options.sellerDb,dayStart(w.repeatFrom),end,listed):agent;
    const repeatReason=human.coverage.status!=='available'?'engagement_source_unavailable':repeatAgent.coverage.status!=='available'?'seller_source_unavailable':
        w.repeatFrom<w.retainedFrom?'raw_events_expired':null;
    const repeats=repeatReason===null?(()=>{
        const active=new Map<string,Set<string>>(),paid=new Set(repeatAgent.owners.filter(r=>r.day>=w.repeatFrom).map(r=>r.owner));
        for(const r of human.operators){const days=active.get(r.owner)??new Set<string>();days.add(r.day);active.set(r.owner,days);}
        return [...active].filter(([owner,days])=>days.size>=2&&paid.has(owner)).length;
    })():null;
    const scanned=options.chain?await chainActivity(options,agent.payments,agent.coverage.status==='available',start,end,
        client??createPublicClient({chain:giwaSepolia,transport:throttledHttp(requireGiwaRpcUrl(process.env.GIWA_SEPOLIA_RPC_URL),{}, {timeout:15_000,retryCount:0})}),agent.excludedPayments):null;
    const {exclusion:chainExclusion,payersByDay,...chain}=scanned??{exclusion:null,payersByDay:null};
    const chainReport=scanned?chain as Omit<NonNullable<typeof scanned>,'exclusion'|'payersByDay'>:null;
    // A day with no kept payment has zero payers only when the payments were actually checked.
    const payerWallets=(day:string)=>payersByDay?(payersByDay.has(day)?payersByDay.get(day)?.size??null:0):null;
    // Every Seoul day of the range gets a row, so a day with no admission and no kept payment still reports its payer count (0, or null when unchecked).
    const calendar=agent.report&&(()=>{
        const rows=new Map(agent.report.daily.map(d=>[d.day,d]));
        for(let day=since;day<=w.through;day=seoulDay(dayStart(day)+DAY_MS))if(!rows.has(day))rows.set(day,{day,autonomousOwnerWallets:0,chainVerifiedPayerWallets:null,completedAdmissions:0});
        return [...rows.values()].sort((a,b)=>a.day.localeCompare(b.day));
    })();
    const autonomous=agent.report&&calendar&&{...agent.report,daily:calendar.map(d=>({...d,chainVerifiedPayerWallets:payerWallets(d.day)}))};
    const window=w.extended?{since,through:w.through,todayPartial:w.throughPartial,rangeDeclaredByOperator:w.ranged}:{since,through:w.through,todayPartial:true};
    const repeat=w.ranged?{repeatOperatorsLast7DaysOfRange:repeats,repeatWindow:{from:w.repeatFrom,through:w.through},repeatOperatorsUnavailableReason:repeatReason}
        :w.extended?{repeatOperatorsLast7Days:repeats,repeatOperatorsUnavailableReason:repeatReason}:{repeatOperatorsLast7Days:repeats};
    const exclusions=options.exclude?{fileSha256:options.exclude.sha256,listed:options.exclude.wallets.size,
        byLabel:Object.fromEntries(EXCLUSION_LABELS.map(label=>[label,[...options.exclude!.wallets.values()].filter(l=>l===label).length])),
        matched:{engagementOwners:human.exclusion?.engagementOwners??null,engagementBrowsers:human.exclusion?.engagementBrowsers??null,
            sellerActors:agent.exclusion?.sellerActors??null,sellerPayers:agent.exclusion?.sellerPayers??null,
            chainMintOwners:chainExclusion?.matched.chainMintOwners??null,chainRerequestOwners:chainExclusion?.matched.chainRerequestOwners??null,chainClaimActors:chainExclusion?.matched.chainClaimActors??null},
        removed:{engagementEvents:human.exclusion?.engagementEvents??null,completedAdmissions:agent.exclusion?.completedAdmissions??null,paidOrders:agent.exclusion?.paidOrders??null,
            paymentTransactions:agent.exclusion?.paymentTransactions??null,payerWallets:agent.exclusion?.sellerPayers??null,mintTransactions:chainExclusion?.removed.mintTransactions??null,rerequestTransactions:chainExclusion?.removed.rerequestTransactions??null,
            revealTransactions:chainExclusion?.removed.revealTransactions??null,claimTransactions:chainExclusion?.removed.claimTransactions??null,distinctTransactions:chainExclusion?.removed.distinctTransactions??null},
        residual:{unattributedRevealTransactions:chainExclusion?.residual.unattributedRevealTransactions??null},
        unfilterable:['engagement.totals','browsers that never signed in with a listed wallet']}:null;
    const cohort=options.exclude
        ?`Wallets in the Operator-supplied exclusion list (${options.exclude.wallets.size}) were excluded from owner-, actor- and payer-based counts and their browsers from browser counts; engagement.totals, browsers that never signed in with a listed wallet, and exclusions.residual.unattributedRevealTransactions reveal transactions may still include internal activity. Validate the real pilot cohort separately before claiming adoption.`
        :'Staff and operational canaries are included if present in supplied sources. Validate the real pilot cohort separately before claiming adoption.';
    return {generatedAt:new Date(now).toISOString(),timezone:'Asia/Seoul',window,
        complete:human.coverage.status==='available'&&agent.coverage.status==='available'&&chainReport?.coverage.status==='complete'&&human.rawCoverage==='retained'&&repeats!==null,
        sources:{engagement:human.coverage,seller:agent.coverage,chain:chainReport?{status:chainReport.coverage.status}:{status:'missing',reason:'chain_verification_not_requested'}},
        engagement:human.report,autonomous,...repeat,
        repeatOperatorDefinition:'Authenticated foreground operator actions (operator_action, mint_started, outing_started) on at least two Seoul calendar days in the last seven, plus a completed verified paid admission in that interval.',
        ...(options.exclude?{exclusions}:{}),
        chain:chainReport,limitations:['Missing or incomplete sources are unknown, never zero.','No wallet, visitor, session, token or transaction identifiers are printed.','Collection block range coverage is operator-declared; this report cannot prove acquisition causality, unique people, anti-Sybil quality, or revenue.',cohort]};
}
const ISO_INSTANT=/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/;
export function parseReportOptions(argv:string[]):ReportOptions{
    const {values}=parseArgs({args:argv,strict:true,allowPositionals:false,options:{
        'engagement-db':{type:'string'},'engagement-sql':{type:'string'},'seller-db':{type:'string'},'as-of':{type:'string'},
        chain:{type:'boolean'},collection:{type:'string'},'from-block':{type:'string'},'to-block':{type:'string'},
        'from-date':{type:'string'},'to-date':{type:'string'},'snapshot-taken-at':{type:'string'},'exclude-wallets':{type:'string'},
    }});
    if(values['engagement-db']&&values['engagement-sql'])throw failure('ambiguous_engagement_source');
    if(values['as-of']&&!ISO_INSTANT.test(values['as-of']))throw failure('invalid_cutoff');
    const asOf=values['as-of']?Date.parse(values['as-of']):Date.now();if(!Number.isFinite(asOf))throw failure('invalid_cutoff');
    checkRange(values['from-date'],values['to-date'],asOf);
    let snapshotTakenAt:number|undefined;
    if(values['snapshot-taken-at']!==undefined){
        snapshotTakenAt=ISO_INSTANT.test(values['snapshot-taken-at'])?Date.parse(values['snapshot-taken-at']):NaN;
        if(!Number.isFinite(snapshotTakenAt)||snapshotTakenAt<asOf)throw failure('invalid_snapshot_time');
    }
    if(values.chain&&(!values.collection||!isAddress(values.collection)||!/^(0|[1-9][0-9]{0,19})$/.test(values['from-block']??'')||!/^(0|[1-9][0-9]{0,19})$/.test(values['to-block']??'')))throw failure('explicit_chain_range_required');
    if(!values.chain&&(values.collection||values['from-block']||values['to-block']))throw failure('chain_flag_required');
    return {engagementDb:values['engagement-db'],engagementSql:values['engagement-sql'],sellerDb:values['seller-db'],asOf,chain:values.chain,
        collection:values.collection as Address|undefined,fromBlock:values['from-block']?BigInt(values['from-block']):undefined,toBlock:values['to-block']?BigInt(values['to-block']):undefined,
        ...(values['from-date']!==undefined?{fromDay:values['from-date'],toDay:values['to-date']}:{}),...(snapshotTakenAt!==undefined?{snapshotTakenAt}:{}),
        ...(values['exclude-wallets']!==undefined?{exclude:readExclusionFile(values['exclude-wallets'])}:{})};
}
if(import.meta.main){
    try{const report=await guardiansReport(parseReportOptions(process.argv.slice(2)));console.log(JSON.stringify(report,null,2));process.exitCode=report.complete?0:2;}
    catch(e){
        // Only the script's own failure codes are printed; anything else could carry a path or provider text.
        const code=e instanceof Error&&/^[a-z_]+$/.test(e.message)?` (${e.message})`:'';
        console.error(`Report unavailable${code}. Use read-only --engagement-db OR data-only --engagement-sql, --seller-db, --as-of ISO; optional --from-date YYYY-MM-DD --to-date YYYY-MM-DD (Seoul days, inclusive, both, ending at or before --as-of), --snapshot-taken-at ISO (when the engagement snapshot was made, not before --as-of), --exclude-wallets FILE (JSON {"wallets":[{"address","label":"staff"|"canary"|"scripted"}]}, at most 10000), --chain --collection ADDRESS --from-block N --to-block N. No source was modified.`);
        process.exitCode=1;
    }
}
