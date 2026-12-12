import {afterEach,describe,expect,test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {encodeAbiParameters,encodeEventTopics,type Address,type Hex,type Log} from 'viem';
import {guardianAbi} from '../packages/arcade/src/guardian-abi';
import {MOCK_USDC} from '../packages/shared/src/index';
import {ARCADE_PAY_TO} from '../packages/arcade/src/tickets';
import {TRANSFER_EVENT_TOPIC} from '../packages/delegation/src/index';
import {guardiansReport,importEngagementSql,parseReportOptions,readExclusionFile,type ChainClient} from './arcade-guardians-report';

const now=Date.parse('2026-10-20T12:00:00+09:00'),owner='0x1111111111111111111111111111111111111111' as Address,bot='0x2222222222222222222222222222222222222222' as Address;
const payer='0x3333333333333333333333333333333333333333' as Address,collection='0x5555555555555555555555555555555555555555' as Address;
const hash=`0x${'aa'.repeat(32)}` as Hex,second=`0x${'bb'.repeat(32)}` as Hex,blockHash=`0x${'cc'.repeat(32)}` as Hex;
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function dir(){const p=mkdtempSync(join(tmpdir(),'guardian-report-'));dirs.push(p);return p;}
const at=(day:string)=>Date.parse(day+'T12:00:00+09:00');
function fixtures(empty=false){
    const path=dir(),engagementDb=join(path,'engagement.sqlite'),sellerDb=join(path,'seller.sqlite'),e=new Database(engagementDb),s=new Database(sellerDb);
    e.exec(readFileSync(new URL('../apps/web/src/arcade/engagement/schema.sql',import.meta.url),'utf8'));
    s.exec('CREATE TABLE arcade_guardian_results(actor TEXT,created_at INTEGER,payment_tx TEXT); CREATE TABLE orders(seller_slug TEXT,status TEXT,tx_hash TEXT,payer TEXT,amount_base TEXT,created_at INTEGER)');
    if(!empty){
        for(const [visitor,day] of [['private-browser-a','2026-10-10'],['private-browser-b','2026-10-19'],['private-browser-c','2026-10-10']]){
            e.query('INSERT INTO arcade_engagement_visitors VALUES(?,?,?,?,?,?)').run(visitor!,at(day!),now+10000000,now,'private-session-'+visitor,at(day!));
        }
        let id=0;
        const event=(visitor:string,day:string,event:string,identity:string|null=null,trust='client_reported',result:string|null=null,run:string|null=null)=>
            e.query('INSERT INTO arcade_engagement_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('event-'+(++id),visitor,'private-session-'+visitor,identity,event,event.startsWith('practice')?'stamp':null,run,result,'ko',at(day),day,trust);
        event('private-browser-a','2026-10-10','practice_opened',null,'client_reported',null,'practice-run-1');
        event('private-browser-a','2026-10-10','practice_finished',null,'client_reported','completed','practice-run-1');
        event('private-browser-a','2026-10-10','profile_authenticated',owner,'server_authenticated');
        event('private-browser-a','2026-10-10','operator_action',owner);
        event('private-browser-a','2026-10-11','operator_action',owner);
        event('private-browser-a','2026-10-17','mint_started',owner);
        event('private-browser-a','2026-10-18','outing_started',owner);
        event('private-browser-b','2026-10-19','guardian_cta');
        event('private-browser-c','2026-10-10','landing_viewed');
        event('private-browser-c','2026-10-10','guardian_cta');
        // Arriving again is not returning: a page arrival alone never counts as retention.
        event('private-browser-c','2026-10-11','arcade_entered');
        for(const [visitor,source] of [['private-browser-a','x'],['private-browser-c','telegram']])e.query('INSERT INTO arcade_engagement_sources VALUES(?,?)').run(visitor!,source!);
        for(const [actor,tx] of [[owner,hash],[bot,second]]){
            s.query('INSERT INTO arcade_guardian_results VALUES(?,?,?)').run(actor!,at('2026-10-18'),tx!);
            s.query('INSERT INTO orders VALUES(?,?,?,?,?,?)').run('mapae-arcade','paid',tx!,payer,'1000000',at('2026-10-18'));
        }
        // Deliberately duplicated journal link tests transaction/volume deduplication.
        s.query('INSERT INTO orders VALUES(?,?,?,?,?,?)').run('mapae-arcade','paid',hash.toUpperCase().replace('0X','0x'),payer,'1000000',at('2026-10-18'));
    }
    e.close();s.close();return {engagementDb,sellerDb,asOf:now};
}
function collectionLog(eventName:'MintRequested'|'BirthRerequested'|'ResultClaimed'|'BirthRevealed',tx=hash):Log {
    const args=eventName==='MintRequested'||eventName==='BirthRerequested'?{owner,tokenId:1n,sequence:1n}:eventName==='ResultClaimed'?{resultId:hash,tokenId:1n,paymentTx:hash}:{tokenId:1n,sequence:1n};
    const data=eventName==='ResultClaimed'?encodeAbiParameters([{type:'address'}],[owner]):encodeAbiParameters([{type:'bytes32'}],[hash]);
    return {address:collection,topics:encodeEventTopics({abi:guardianAbi,eventName,args} as Parameters<typeof encodeEventTopics>[0]),data,
        blockNumber:10n,blockHash,transactionHash:tx,transactionIndex:0,logIndex:0,removed:false} as Log;
}
const transfer:Log[]=[{address:MOCK_USDC.address,topics:[TRANSFER_EVENT_TOPIC,`0x${payer.slice(2).padStart(64,'0')}`,`0x${ARCADE_PAY_TO.slice(2).toLowerCase().padStart(64,'0')}`],data:`0x${(1_000_000n).toString(16).padStart(64,'0')}`,
    blockNumber:10n,blockHash,transactionHash:hash,transactionIndex:0,logIndex:0,removed:false}];
function chain(overrides:Partial<ChainClient>={}):ChainClient{
    return {getChainId:async()=>91342,getBlock:async()=>({number:20n,hash:blockHash,timestamp:BigInt(at('2026-10-18')/1000)}),
        getLogs:async()=>[collectionLog('MintRequested'),collectionLog('MintRequested'),collectionLog('ResultClaimed'),collectionLog('BirthRevealed',second)],
        getTransactionReceipt:async()=>({status:'success',blockNumber:10n,blockHash,logs:transfer}),...overrides};
}
const scan={chain:true,collection,fromBlock:1n,toBlock:20n};

describe('truthful aggregate adoption report',()=>{
    test('browser, foreground owner and autonomous owner metrics stay separate; mature denominator is exact',async()=>{
        const f=fixtures(),beforeE=readFileSync(f.engagementDb),beforeS=readFileSync(f.sellerDb);
        const report=await guardiansReport(f);
        expect(report.engagement?.daily.find(d=>d.day==='2026-10-10')).toMatchObject({browser_dau:2,owner_dau:1,practice_completed:1});
        expect(report.autonomous).toMatchObject({completedAdmissions:2,autonomousOwnerWallets:2,sellerReportedPaidOrders:3,sellerReportedPaidTransactions:2,testTokenPaidVolumeBaseUnits:'2000000',isRevenue:false});
        expect(report.engagement?.matureRetention.d1).toMatchObject({eligible:2,returned:1,rate:0.5,immatureVisitors:1});
        expect(report.engagement?.matureRetention.d7).toMatchObject({eligible:2,returned:1,rate:0.5,immatureVisitors:1});
        expect(report.repeatOperatorsLast7Days).toBe(1);expect(report.complete).toBe(false);
        expect(report.engagement?.daily.find(d=>d.day==='2026-10-11')).toMatchObject({browser_visitors:2,browser_dau:1});
        expect(report.engagement?.funnel.bySource).toEqual([
            {source:'telegram',landing:1,arcade:1,practiced:0,connected:0,mint_started:0,outing_started:0,faucet_opened:0,faucet_musdc:0,faucet_eth:0},
            {source:'unknown',landing:0,arcade:0,practiced:0,connected:0,mint_started:0,outing_started:0,faucet_opened:0,faucet_musdc:0,faucet_eth:0},
            {source:'x',landing:0,arcade:0,practiced:1,connected:1,mint_started:1,outing_started:1,faucet_opened:0,faucet_musdc:0,faucet_eth:0},
        ]);
        const output=JSON.stringify(report);for(const secret of [owner,bot,payer,hash,'private-browser-a','private-session','practice-run-1',f.engagementDb])expect(output).not.toContain(secret);
        expect(readFileSync(f.engagementDb)).toEqual(beforeE);expect(readFileSync(f.sellerDb)).toEqual(beforeS);
    });
    test('provided empty sources yield known zeros but no eligible retention rate',async()=>{
        const report=await guardiansReport(fixtures(true));
        expect(report.sources.engagement.status).toBe('available');expect(report.autonomous?.completedAdmissions).toBe(0);
        expect(report.engagement?.matureRetention.d1).toEqual({returned:null,eligible:0,rate:null,immatureVisitors:0});
        expect(report.engagement?.matureRetention.d7.rate).toBeNull();
    });
    test('missing or invalid sources are unknown and never fabricate a zero cohort',async()=>{
        const missing=await guardiansReport({asOf:now});
        expect(missing.engagement).toBeNull();expect(missing.autonomous).toBeNull();expect(missing.repeatOperatorsLast7Days).toBeNull();
        expect(missing.complete).toBe(false);
        const invalid=await guardiansReport({asOf:now,engagementDb:join(dir(),'does-not-exist.sqlite'),sellerDb:join(dir(),'absent.sqlite')});
        expect(invalid.sources.engagement.status).toBe('invalid');expect(invalid.sources.seller.status).toBe('invalid');
        expect(invalid.autonomous).toBeNull();
    });
    test('as-of earlier than captured raw data fails explicitly rather than including future events',async()=>{
        const f=fixtures(),report=await guardiansReport({...f,asOf:at('2026-10-11')});
        expect(report.sources.engagement.status).toBe('invalid');expect(report.engagement).toBeNull();
    });
    test('executable CLI writes aggregate JSON and exits 2 for intentionally missing chain coverage',()=>{
        const f=fixtures(),script=new URL('./arcade-guardians-report.ts',import.meta.url).pathname;
        const process=Bun.spawnSync([Bun.which('bun')!,'--no-env-file',script,'--engagement-db',f.engagementDb,'--seller-db',f.sellerDb,'--as-of',new Date(now).toISOString()]);
        expect(process.exitCode).toBe(2);expect(process.stderr.toString()).toBe('');
        const report=JSON.parse(process.stdout.toString());expect(report.autonomous.completedAdmissions).toBe(2);
        expect(report.sources.chain.status).toBe('missing');expect(process.stdout.toString()).not.toContain(owner);
    });
});
describe('safe data-only D1 export import',()=>{
    const quote=(v:unknown)=>v===null?'NULL':typeof v==='number'?String(v):"'"+String(v).replaceAll("'","''")+"'";
    function exportSql(path:string){
        const db=new Database(path,{readonly:true});
        try{return 'PRAGMA defer_foreign_keys=TRUE;\n'+['arcade_engagement_visitors','arcade_engagement_events','arcade_engagement_daily','arcade_engagement_sources'].flatMap(table=>
            db.query(`SELECT * FROM ${table}`).all().map(row=>`INSERT INTO "${table}" VALUES(${Object.values(row as object).map(quote).join(',')});`)).join('\n');}
        finally{db.close();}
    }
    test('actual SQLite export data reproduces the report without replaying SQL code or counter triggers',async()=>{
        const f=fixtures(),sql=exportSql(f.engagementDb),file=join(dir(),'engagement.sql');writeFileSync(file,sql);
        const dbReport=await guardiansReport(f),sqlReport=await guardiansReport({engagementSql:file,sellerDb:f.sellerDb,asOf:now});
        expect(sqlReport.engagement).toEqual(dbReport.engagement);expect(sqlReport.repeatOperatorsLast7Days).toBe(1);
        expect(readFileSync(file,'utf8')).toBe(sql);
    });
    test('rejects executable SQL, unexpected tables, expressions, missing columns and oversized integers',()=>{
        for(const sql of [
            "ATTACH DATABASE '/tmp/forbidden.sqlite' AS x;",
            "PRAGMA writable_schema=ON;","SELECT load_extension('bad');",
            'INSERT INTO arcade_profiles VALUES(1);',
            "INSERT INTO arcade_engagement_daily VALUES('2026-10-10','event','client_reported',abs(-1));",
            "INSERT INTO arcade_engagement_daily VALUES('2026-10-10','event','client_reported',9007199254740992);",
            "INSERT INTO arcade_engagement_daily VALUES('2026-10-10','event','client_reported',1),;",
            "INSERT INTO arcade_engagement_daily(day,event) VALUES('x','y');",
            "INSERT INTO arcade_engagement_daily VALUES('x','y','client_reported',1)"
        ])expect(()=>importEngagementSql(sql)).toThrow();
        const db=importEngagementSql("INSERT INTO arcade_engagement_daily VALUES('2026-10-10','test;quoted''event','client_reported',1);");
        expect(db.query('SELECT count FROM arcade_engagement_daily').get()).toEqual({count:1});
        expect(()=>db.exec('DELETE FROM arcade_engagement_daily')).toThrow();db.close();
    });
});
describe('bounded canonical chain evidence',()=>{
    test('mint/payment/claim overlap deduplicates by chain and transaction hash',async()=>{
        const report=await guardiansReport({...fixtures(),...scan},chain());
        expect(report.chain?.coverage.status).toBe('complete');expect(report.complete).toBe(true);
        expect(report.chain?.completeCounts).toEqual({mintTransactions:1,mintedTokens:1,revealTransactions:1,claimTransactions:1,claimActorWallets:1,paymentTransactions:2,distinctTransactions:2});
        expect(JSON.stringify(report)).not.toContain(owner);expect(JSON.stringify(report)).not.toContain(hash);
    });
    test('a birth re-request is not counted as a mint',async()=>{
        const report=await guardiansReport({...fixtures(),...scan},chain({getLogs:async()=>[collectionLog('MintRequested'),collectionLog('BirthRerequested',second)]}));
        expect(report.chain?.completeCounts).toMatchObject({mintTransactions:1,mintedTokens:1});
    });
    test('range failures, unsafe head and orphaned payments retain explicit incomplete coverage',async()=>{
        for(const c of [
            chain({getLogs:async()=>{throw Error('provider api key must never print');}}),
            chain({getBlock:async input=>({number:'blockTag'in input?9n:10n,hash:blockHash,timestamp:BigInt(at('2026-10-18')/1000)})}),
            chain({getTransactionReceipt:async()=>({status:'success',blockNumber:10n,blockHash:second,logs:transfer})}),
            chain({getChainId:async()=>1}),
        ]){
            const report=await guardiansReport({...fixtures(),...scan},c);
            expect(report.complete).toBe(false);expect(report.chain?.completeCounts).toBeNull();
            expect(JSON.stringify(report)).not.toContain('provider api key');
        }
    });
    test('chain results without a seller source never mean zero payments',async()=>{
        const report=await guardiansReport({...scan,asOf:now},chain());
        expect(report.chain?.observedConfirmed.mintTransactions).toBe(1);
        expect(report.chain?.observedConfirmed.paymentTransactions).toBeNull();expect(report.chain?.observedConfirmed.distinctTransactions).toBeNull();
        expect(report.chain?.completeCounts).toBeNull();
    });
    test('range over bound never calls RPC; command rejects accidental unbounded scans',async()=>{
        let calls=0;const c=chain({getChainId:async()=>{calls++;return 91342;}});
        const r=await guardiansReport({...scan,asOf:now,toBlock:1_000_001n},c);expect(r.chain?.completeCounts).toBeNull();expect(calls).toBe(0);
        for(const argv of [['--chain'],['--chain','--collection',collection,'--from-block','0'],['--from-block','1'],['--engagement-db','x','--engagement-sql','y'],['--as-of','2026-10-10']])
            expect(()=>parseReportOptions(argv)).toThrow();
        expect(parseReportOptions(['--as-of','2026-10-20T03:00:00Z',...['--chain','--collection',collection,'--from-block','1','--to-block','20']]).fromBlock).toBe(1n);
    });
});
describe('explicit historical range',()=>{
    const range={fromDay:'2026-10-10',toDay:'2026-10-19'};
    test('a completed range older than 29 days before the cutoff is reported in full',async()=>{
        const f=fixtures(), db=new Database(f.engagementDb);
        try {
            for(const [event,day] of [['studio_granted','2026-10-10'],['studio_payment_seen','2026-10-19'],['studio_revoked','2026-10-20']] as const)
                db.query('INSERT INTO arcade_engagement_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(event,'private-browser-c','private-session-c',null,event,null,null,null,'ko',at(day),day,'client_reported');
        } finally {db.close();}
        const asOf=Date.parse('2026-11-10T12:00:00+09:00'),report=await guardiansReport({...f,asOf,...range});
        expect(report.engagement?.studio).toEqual({granted:1,payment_seen:1,revoked:0});
        expect((await guardiansReport({...f,asOf,...range,fromDay:'2026-10-11'})).engagement?.studio).toEqual({granted:0,payment_seen:0,revoked:0});
        expect(report.window).toEqual({since:'2026-10-10',through:'2026-10-19',todayPartial:false,rangeDeclaredByOperator:true});
        expect(report.engagement?.sourceCoverage).toMatchObject({rawCoverage:'retained',retainedFrom:'2026-10-07',collectionUptimeDeclaredByOperator:true});
        expect(report.engagement?.daily.find(d=>d.day==='2026-10-10')).toMatchObject({browser_dau:2,owner_dau:1,practice_completed:1});
        expect(report.autonomous?.completedAdmissions).toBe(2);
        expect(report).toMatchObject({repeatOperatorsLast7DaysOfRange:1,repeatWindow:{from:'2026-10-13',through:'2026-10-19'},repeatOperatorsUnavailableReason:null});
        expect(report).not.toHaveProperty('repeatOperatorsLast7Days');
        // A cohort target after the range is immature even though that day has ended before the cutoff.
        expect(report.engagement?.cohorts.find(c=>c.day==='2026-10-19')?.d1.mature).toBe(false);
        expect(report.engagement?.cohorts.find(c=>c.day==='2026-10-10')?.d7).toMatchObject({mature:true,returned:1});
    });
    test('the repeat window keeps its own seven days when the range is shorter',async()=>{
        const report=await guardiansReport({...fixtures(),asOf:now,fromDay:'2026-10-19',toDay:'2026-10-19'});
        expect(report.autonomous?.completedAdmissions).toBe(0);
        expect(report).toMatchObject({repeatOperatorsLast7DaysOfRange:1,repeatWindow:{from:'2026-10-13',through:'2026-10-19'}});
    });
    test('raw history past the retention edge of the snapshot is unknown, never zero; ledger counts stay',async()=>{
        const report=await guardiansReport({...fixtures(),asOf:Date.parse('2026-12-20T12:00:00+09:00'),...range});
        expect(report.engagement).toMatchObject({daily:null,cohorts:null,matureRetention:null,funnel:null,studio:null,rawEventsUnavailableReason:'raw_events_expired',sourceCoverage:{rawCoverage:'expired'}});
        expect(report.autonomous?.completedAdmissions).toBe(2);
        expect(report).toMatchObject({repeatOperatorsLast7DaysOfRange:null,repeatOperatorsUnavailableReason:'raw_events_expired'});
        expect(report.complete).toBe(false);
    });
    test('a range ending after --as-of, a half range or a snapshot before the cutoff is rejected with a failure code',async()=>{
        const asOf=['--as-of','2026-10-20T03:00:00Z'];
        expect(()=>parseReportOptions([...asOf,'--from-date','2026-10-01','--to-date','2026-10-21'])).toThrow('date_range_after_cutoff');
        for(const argv of [['--from-date','2026-10-01'],['--from-date','2026-10-05','--to-date','2026-10-01'],['--from-date','2026-02-30','--to-date','2026-03-01']])
            expect(()=>parseReportOptions([...asOf,...argv])).toThrow('invalid_date_range');
        expect(()=>parseReportOptions([...asOf,'--snapshot-taken-at','2026-10-19T00:00:00Z'])).toThrow('invalid_snapshot_time');
        expect(parseReportOptions([...asOf,'--from-date','2026-10-01','--to-date','2026-10-20'])).toMatchObject({fromDay:'2026-10-01',toDay:'2026-10-20'});
        await expect(guardiansReport({asOf:now,fromDay:'2026-10-01',toDay:'2026-10-21'})).rejects.toThrow('date_range_after_cutoff');
        const f=fixtures(),script=new URL('./arcade-guardians-report.ts',import.meta.url).pathname;
        const cli=Bun.spawnSync([Bun.which('bun')!,'--no-env-file',script,'--seller-db',f.sellerDb,...asOf,'--from-date','2026-10-01','--to-date','2026-10-21']);
        expect(cli.exitCode).toBe(1);expect(cli.stdout.toString()).toBe('');expect(cli.stderr.toString()).toContain('(date_range_after_cutoff)');
        expect(cli.stderr.toString()).toContain('--from-date');expect(cli.stderr.toString()).toContain('--exclude-wallets');
    });
});
describe('internal-wallet exclusion',()=>{
    const canary='0x4444444444444444444444444444444444444444';
    function exclusionFile(wallets:unknown){const file=join(dir(),'internal.json');writeFileSync(file,JSON.stringify({wallets}));return file;}
    const staff=()=>readExclusionFile(exclusionFile([{address:owner,label:'staff'},{address:canary,label:'canary'}]));
    test('listed wallets disappear from owner-, actor- and payer-based counts and only counts are printed',async()=>{
        const report=await guardiansReport({...fixtures(),...scan,exclude:staff()},chain());
        expect(report.engagement?.daily.find(d=>d.day==='2026-10-10')).toMatchObject({browser_dau:1,owner_dau:0,practice_completed:0});
        expect(report.autonomous).toMatchObject({completedAdmissions:1,autonomousOwnerWallets:1,sellerReportedPaidOrders:3});
        expect(report.repeatOperatorsLast7Days).toBe(0);
        expect(report.chain?.completeCounts).toMatchObject({mintTransactions:0,revealTransactions:0,claimTransactions:0,claimActorWallets:0,paymentTransactions:2});
        expect(report.exclusions).toMatchObject({listed:2,byLabel:{staff:1,canary:1,scripted:0},
            matched:{engagementOwners:1,engagementBrowsers:1,sellerActors:1,sellerPayers:0,chainMintOwners:1,chainClaimActors:1},
            removed:{completedAdmissions:1,paidOrders:0,mintTransactions:1,revealTransactions:1,claimTransactions:1},residual:{unattributedRevealTransactions:0}});
        expect(report.exclusions?.fileSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(report.limitations.join(' ')).not.toContain('Staff and operational canaries are included');
        const output=JSON.stringify(report);for(const secret of [owner,canary,owner.toLowerCase(),payer,hash,'private-browser-a'])expect(output).not.toContain(secret);
    });
    test('listed payers drop their paid orders',async()=>{
        const report=await guardiansReport({...fixtures(),exclude:readExclusionFile(exclusionFile([{address:payer,label:'scripted'}]))});
        expect(report.autonomous).toMatchObject({sellerReportedPaidOrders:0,sellerReportedPaidTransactions:0,completedAdmissions:2});
        expect(report.exclusions?.removed).toMatchObject({paidOrders:3,paymentTransactions:2});expect(report.exclusions?.matched.sellerPayers).toBe(1);
    });
    test('removed distinct transactions are the union before filtering minus the union after, payments included',async()=>{
        const listedPayer=readExclusionFile(exclusionFile([{address:payer,label:'scripted'}]));
        const plain=await guardiansReport({...fixtures(),...scan},chain({getLogs:async()=>[]}));expect(plain.chain?.completeCounts?.distinctTransactions).toBe(2);
        const report=await guardiansReport({...fixtures(),...scan,exclude:listedPayer},chain({getLogs:async()=>[]}));
        expect(report.chain?.completeCounts?.distinctTransactions).toBe(0);
        expect(report.exclusions?.removed).toMatchObject({paymentTransactions:2,distinctTransactions:2});
        // A kept payment still holds its transaction in the union, so dropping the owner's mint and claim removes nothing distinct.
        const owners=await guardiansReport({...fixtures(),...scan,exclude:staff()},chain());expect(owners.exclusions?.removed.distinctTransactions).toBe(0);
        const both=await guardiansReport({...fixtures(),...scan,exclude:readExclusionFile(exclusionFile([{address:payer,label:'scripted'},{address:owner,label:'staff'}]))},chain());
        expect(both.chain?.completeCounts?.distinctTransactions).toBe(0);expect(both.exclusions?.removed.distinctTransactions).toBe(2);
        // An excluded payment that cannot be confirmed leaves the removed union unknown, never a guessed number.
        const unconfirmed=await guardiansReport({...fixtures(),...scan,exclude:listedPayer},chain({getLogs:async()=>[],getTransactionReceipt:async()=>({status:'reverted',blockNumber:10n,blockHash,logs:transfer})}));
        expect(unconfirmed.exclusions?.removed.distinctTransactions).toBeNull();
    });
    test('a reveal is attributed by its earlier out-of-range request in the scanned blocks',async()=>{
        const old=Date.parse('2026-09-01T12:00:00+09:00');
        const c=chain({getBlock:async input=>'blockNumber'in input&&input.blockNumber===5n?{number:5n,hash:blockHash,timestamp:BigInt(old/1000)}:{number:20n,hash:blockHash,timestamp:BigInt(at('2026-10-18')/1000)},
            getLogs:async()=>[{...collectionLog('MintRequested'),blockNumber:5n},collectionLog('BirthRevealed',second)]});
        const kept=await guardiansReport({...fixtures(),...scan},c);expect(kept.chain?.completeCounts).toMatchObject({mintTransactions:0,revealTransactions:1});
        const report=await guardiansReport({...fixtures(),...scan,exclude:staff()},c);
        expect(report.chain?.completeCounts).toMatchObject({mintTransactions:0,revealTransactions:0});
        expect(report.exclusions).toMatchObject({removed:{mintTransactions:0,revealTransactions:1},residual:{unattributedRevealTransactions:0}});
        const residual=await guardiansReport({...fixtures(),...scan,exclude:staff()},chain({getLogs:async()=>[collectionLog('BirthRevealed',second)]}));
        expect(residual.chain?.completeCounts?.revealTransactions).toBe(1);expect(residual.exclusions?.residual.unattributedRevealTransactions).toBe(1);
    });
    test('the whole file is rejected on a bad address, a bad label or too many entries',()=>{
        for(const wallets of [[{address:'0x12',label:'staff'}],[{address:owner,label:'friend'}],Array.from({length:10_001},()=>({address:owner,label:'staff'}))])
            expect(()=>readExclusionFile(exclusionFile(wallets))).toThrow('invalid_exclusion_file');
        expect(()=>parseReportOptions(['--exclude-wallets',join(dir(),'absent.json')])).toThrow('invalid_exclusion_file');
    });
    test('the CLI prints the excluded wallet count and no address',()=>{
        const f=fixtures(),file=exclusionFile([{address:owner,label:'staff'}]),script=new URL('./arcade-guardians-report.ts',import.meta.url).pathname;
        const cli=Bun.spawnSync([Bun.which('bun')!,'--no-env-file',script,'--engagement-db',f.engagementDb,'--seller-db',f.sellerDb,'--as-of',new Date(now).toISOString(),'--exclude-wallets',file]);
        expect(cli.exitCode).toBe(2);const out=cli.stdout.toString(),report=JSON.parse(out);
        expect(report.exclusions.listed).toBe(1);expect(report.repeatOperatorsLast7Days).toBe(0);
        for(const secret of [owner,owner.toLowerCase(),payer,file])expect(out).not.toContain(secret);
    });
});
describe('chain-verified paying wallets per Seoul day',()=>{
    const other='0x6666666666666666666666666666666666666666' as Address;
    const tx=(n:number)=>`0x${n.toString(16).padStart(2,'0').repeat(32)}` as Hex;
    // Each order is (transaction, payer, Seoul day); no completed admission, so every day comes from payments alone.
    function ledger(orders:[Hex,Address,string][]){
        const path=dir(),sellerDb=join(path,'seller.sqlite'),s=new Database(sellerDb);
        s.exec('CREATE TABLE arcade_guardian_results(actor TEXT,created_at INTEGER,payment_tx TEXT); CREATE TABLE orders(seller_slug TEXT,status TEXT,tx_hash TEXT,payer TEXT,amount_base TEXT,created_at INTEGER)');
        for(const [h,p,day] of orders)s.query('INSERT INTO orders VALUES(?,?,?,?,?,?)').run('mapae-arcade','paid',h,p,'1000000',at(day));
        s.close();return {sellerDb,asOf:now,orders};
    }
    const paidBy=(p:Address,h:Hex):Log=>({...transfer[0]!,topics:[TRANSFER_EVENT_TOPIC,`0x${p.slice(2).padStart(64,'0')}`,transfer[0]!.topics[2]!],transactionHash:h} as Log);
    function receipts(orders:[Hex,Address,string][],bad:Partial<Record<Hex,'missing'|'reverted'|'unsafe'>>={}):ChainClient{
        return chain({getLogs:async()=>[],getTransactionReceipt:async({hash:h})=>{
            const p=orders.find(o=>o[0]===h)![1];
            if(bad[h]==='missing')throw Error('receipt not found');
            return {status:bad[h]==='reverted'?'reverted':'success',blockNumber:bad[h]==='unsafe'?30n:10n,blockHash,logs:[paidBy(p,h)]};
        }});
    }
    const day=(report:Awaited<ReturnType<typeof guardiansReport>>,d:string)=>report.autonomous?.daily.find(r=>r.day===d)?.chainVerifiedPayerWallets;
    test('two confirmed payments by one payer on one day count one wallet; the same payer on two days counts on each',async()=>{
        const f=ledger([[tx(1),payer,'2026-10-17'],[tx(2),payer,'2026-10-17'],[tx(3),payer,'2026-10-18'],[tx(4),other,'2026-10-18']]);
        const report=await guardiansReport({...f,...scan},receipts(f.orders));
        expect(day(report,'2026-10-17')).toBe(1);expect(day(report,'2026-10-18')).toBe(2);
        expect(report.autonomous?.daily.find(r=>r.day==='2026-10-17')).toEqual({day:'2026-10-17',autonomousOwnerWallets:0,chainVerifiedPayerWallets:1,completedAdmissions:0});
        const output=JSON.stringify(report);for(const secret of [payer,payer.toLowerCase(),other,tx(1),tx(4)])expect(output).not.toContain(secret);
        // Without chain verification the per-day number is unknown, never zero.
        expect(day(await guardiansReport(f),'2026-10-17')).toBeNull();
    });
    test('a listed payer disappears from every day and the removed payer wallets are disclosed',async()=>{
        const f=ledger([[tx(1),payer,'2026-10-17'],[tx(2),payer,'2026-10-18'],[tx(3),other,'2026-10-18']]);
        const file=join(dir(),'internal.json');writeFileSync(file,JSON.stringify({wallets:[{address:payer,label:'scripted'}]}));
        const report=await guardiansReport({...f,...scan,exclude:readExclusionFile(file)},receipts(f.orders));
        expect(day(report,'2026-10-17')).toBe(0);expect(day(report,'2026-10-18')).toBe(1);
        expect(report.exclusions?.removed.payerWallets).toBe(1);
        const plain=await guardiansReport({...f,...scan},receipts(f.orders));expect(day(plain,'2026-10-17')).toBe(1);expect(day(plain,'2026-10-18')).toBe(2);
    });
    test('every Seoul day of the range has a row: inactive and excluded-only days report 0 when checked, null when not',async()=>{
        const empty=ledger([]),range={fromDay:'2026-10-17',toDay:'2026-10-18'};
        const zero={autonomousOwnerWallets:0,completedAdmissions:0};
        const report=await guardiansReport({...empty,...range,...scan},receipts([]));
        expect(report.autonomous?.daily).toEqual([{day:'2026-10-17',...zero,chainVerifiedPayerWallets:0},{day:'2026-10-18',...zero,chainVerifiedPayerWallets:0}]);
        expect((await guardiansReport({...empty,...range})).autonomous?.daily).toEqual([{day:'2026-10-17',...zero,chainVerifiedPayerWallets:null},{day:'2026-10-18',...zero,chainVerifiedPayerWallets:null}]);
        const only=ledger([[tx(1),payer,'2026-10-17']]),file=join(dir(),'internal.json');writeFileSync(file,JSON.stringify({wallets:[{address:payer,label:'scripted'}]}));
        const excluded=await guardiansReport({...only,...range,...scan,exclude:readExclusionFile(file)},receipts(only.orders));
        expect(excluded.autonomous?.daily.map(d=>[d.day,d.chainVerifiedPayerWallets])).toEqual([['2026-10-17',0],['2026-10-18',0]]);
        expect(excluded.exclusions?.removed.payerWallets).toBe(1);
    });
    test('a day whose payments are not all confirmed is null, never a smaller number',async()=>{
        const f=ledger([[tx(1),payer,'2026-10-17'],[tx(2),other,'2026-10-17'],[tx(3),payer,'2026-10-18']]);
        for(const failure of ['missing','reverted','unsafe'] as const){
            const report=await guardiansReport({...f,...scan},receipts(f.orders,{[tx(2)]:failure}));
            expect(day(report,'2026-10-17')).toBeNull();expect(day(report,'2026-10-18')).toBe(1);
        }
        // A chain scan that fails before any receipt is read leaves every day unknown.
        const broken=await guardiansReport({...f,...scan},chain({getChainId:async()=>1}));
        expect(day(broken,'2026-10-17')).toBeNull();expect(day(broken,'2026-10-18')).toBeNull();
    });
});
