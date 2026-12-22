import {createHash, timingSafeEqual} from 'node:crypto';
import {Hono} from 'hono';
import {getAddress, isAddress, type Address} from 'viem';
import {OutingError, validTokenId} from '../outings/validation';
import {resultView, type GuardianLedger} from './ledger';
import type {GuardianHonorBook} from '../ranking/honors';
import type {GuardianClaimBatch, GuardianDetail, GuardianReader, GuardianRoster} from './types';

export function createGuardianApp(options: {
    token?: string; reader?: GuardianReader; ledger?: GuardianLedger; honors?: Pick<GuardianHonorBook,'honor'>;
    claim?: (owner:Address,tokenId:string)=>Promise<GuardianClaimBatch>;
}) {
    const app = new Hono<{Variables:{owner:Address}}>(), digest = (v:string)=>createHash('sha256').update(v).digest();
    app.use('*', async(c,next)=>{
        c.header('Cache-Control','private, no-store'); c.header('X-Content-Type-Options','nosniff');
        if (!options.token || !timingSafeEqual(digest(c.req.header('Authorization')??''),digest(`Bearer ${options.token}`))) return c.json({error:{code:'unauthorized'}},401);
        const owner=c.req.header('X-Mapae-Owner'); if(!owner || !isAddress(owner)) return c.json({error:{code:'unauthorized'}},401);
        c.set('owner',getAddress(owner)); await next();
    });
    app.get('/',async c=>{
        if (!options.reader) return c.json({enabled:false,chainId:91342,collection:null,signer:null,mintFee:null,minted:0,pendingTokenId:null,guardians:[]} satisfies GuardianRoster);
        return c.json(await options.reader.roster(c.get('owner')));
    });
    app.get('/:tokenId',async c=>{
        if(!options.reader || !options.ledger) throw new OutingError('disabled');
        const id=c.req.param('tokenId'); if(!validTokenId(id)) throw new OutingError('invalid_request');
        const cursor=c.req.query('before');
        if (cursor !== undefined && !/^[1-9][0-9]{0,15}$/.test(cursor)) throw new OutingError('invalid_request');
        const owner=c.get('owner'), token=await options.reader.token(id);
        if(token.owner.toLowerCase()!==owner.toLowerCase()) throw new OutingError('not_found');
        const rows=options.ledger.list(options.reader.collection,id,cursor);
        // A claimed payment stays claimed: only rows not yet seen claimed are asked about, all in one request.
        const results=await Promise.all(rows.map(async r=>{
            const claimed=r.claimed??await options.reader!.claimed(r.result.paymentTx);
            if(claimed&&!r.claimed) options.ledger!.markClaimed(r.result.resultId);
            return resultView(r,owner,claimed);
        }));
        return c.json({guardian:token,earned:options.ledger.progress(options.reader.collection,id),honors:options.honors?.honor(id,Date.now())??null,results,
            nextCursor:rows.length===40?options.ledger.cursor(rows.at(-1)!.result.resultId):null} satisfies GuardianDetail);
    });
    app.post('/:tokenId/claims',async c=>{
        if(!options.claim) throw new OutingError('disabled');
        const id=c.req.param('tokenId'); if(!validTokenId(id)) throw new OutingError('invalid_request');
        // The request names one guardian; it cannot select or submit gameplay.
        if (Number(c.req.header('Content-Length')??0)>1024) throw new OutingError('invalid_request');
        return c.json(await options.claim(c.get('owner'),id));
    });
    app.onError(error=>{
        const code=error instanceof OutingError?error.code:'guardian_unavailable';
        const status=code==='not_found'?404:code==='unauthorized'?401:code==='invalid_request'?400:code==='receipt_unconfirmed'?409:503;
        return Response.json({error:{code}},{status,headers:{'Cache-Control':'private, no-store'}});
    });
    return app;
}
