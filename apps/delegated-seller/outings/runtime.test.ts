import {describe, expect, test} from 'bun:test';
import {buildErc7710PaymentRequirements, encodePaymentRequiredHeader, encodePaymentResponseHeader, GIWA_SEPOLIA_CAIP2, MOCK_USDC} from '@mapae/shared';
import {ARCADE_PAY_TO, ARCADE_REDEEMER, ARCADE_SELLER} from '@mapae/arcade/tickets';
import {TRANSFER_EVENT_TOPIC} from '@mapae/delegation';
import {createOutingPayment, readOutingConfig} from './runtime';
import {deployment} from '../deployment';
import type {Job, Pending} from './store';
import {TransactionReceiptNotFoundError, type Hex, type Log} from 'viem';

const tx=`0x${'ab'.repeat(32)}` as Hex;
const payer='0x1234567890123456789012345678901234567890' as const;
const config=readOutingConfig({GIWA_SEPOLIA_RPC_URL:'http://127.0.0.1:8545',ARCADE_OUTINGS_ENABLED:'true',ARCADE_RECEIPT_TOKEN:'test-only-outing-bridge-token-123456789',ARCADE_AGENT_PRIVATE_KEY:`0x${'22'.repeat(32)}`})!;
const job={payer, context:'0x', agent:config.account.address} as Job;
const pending:Pending={game:'stamp',seed:1,header:'same-recorded-header',transaction:null};
const resource={ticket:{shop:{slug:'mapae-arcade'},item:{key:'stamp'},code:'ticket-123',transaction:tx},receipt:{transaction:tx,payer,method:'erc7710',network:GIWA_SEPOLIA_CAIP2,amount:'1',asset:MOCK_USDC.address,payTo:ARCADE_PAY_TO}};
const logs=[{address:MOCK_USDC.address,topics:[TRANSFER_EVENT_TOPIC,`0x${payer.slice(2).padStart(64,'0')}`,`0x${ARCADE_PAY_TO.slice(2).toLowerCase().padStart(64,'0')}`],data:`0x${(1000000n).toString(16).padStart(64,'0')}`} ] as Log[];
function offer(amount='1000000',payTo=ARCADE_PAY_TO) {
    const accepts=buildErc7710PaymentRequirements({amount,payTo,facilitatorAddresses:[ARCADE_REDEEMER],delegationManager:deployment.environment.DelegationManager});
    const body={x402Version:2 as const,resource:{url:`${ARCADE_SELLER}/stamp`},accepts:[accepts]};
    return Response.json(body,{status:402,headers:{'Payment-Required':encodePaymentRequiredHeader(body)}});
}
describe('fixed seller runtime receipt verification',()=>{
    test('replay never signs, targets only the selected fixed ticket and checks the chain Transfer',async()=>{
        let calls=0;
        const payment=createOutingPayment(config,request=>{
            calls++;expect(request.url).toBe(`${ARCADE_SELLER}/stamp`);expect(request.headers.get('Payment-Signature')).toBe(pending.header);
            return Response.json(resource);
        },{getTransactionReceipt:async({hash})=>{expect(hash).toBe(tx);return {status:'success',logs};}});
        expect(await payment.pay(job,pending,()=>{throw new Error('must not sign or replace header');})).toBe(tx);expect(calls).toBe(1);
    });
    test('missing, duplicate, wrong amount or reverted Transfer stays unresolved',async()=>{
        for(const receipt of [{status:'reverted' as const,logs},{status:'success' as const,logs:[]},{status:'success' as const,logs:[...logs,...logs]},
            {status:'success' as const,logs:[{...logs[0]!,data:`0x${(2000000n).toString(16).padStart(64,'0')}` as Hex}]}]){
            const payment=createOutingPayment(config,()=>Response.json(resource),{getTransactionReceipt:async()=>receipt});
            await expect(payment.pay(job,pending,()=>{})).rejects.toThrow('receipt_unconfirmed');
        }
    });
    test('non-200 replay never treats server prose as evidence of payment',async()=>{
        const payment=createOutingPayment(config,()=>Response.json(resource,{status:504}),{getTransactionReceipt:async()=>{throw new Error('must not reach');}});
        await expect(payment.pay(job,pending,()=>{})).rejects.toThrow('payment_unresolved');
    });
    test('changed ticket price or recipient refused before signing/dispatch',async()=>{
        for(const response of [offer('2000000'),offer('1000000',payer)]){
            let calls=0,persisted=false;
            const payment=createOutingPayment(config,()=>{calls++;return response;},{getTransactionReceipt:async()=>{throw new Error('must not reach');}});
            await expect(payment.pay(job,{...pending,header:null},()=>{persisted=true;})).rejects.toThrow();
            expect(calls).toBe(1);expect(persisted).toBe(false);
        }
    });
});
describe('what an answer to a re-presented header says about its payment',()=>{
    /** A refusal as the seller writes it: a status, and the failure receipt when it read the payment. */
    function refusal(status:number,errorReason?:string,transaction:Hex|''='',success=false){
        const receipt=errorReason===undefined?undefined:encodePaymentResponseHeader(success?{success,network:GIWA_SEPOLIA_CAIP2,payer,transaction}:{success,network:GIWA_SEPOLIA_CAIP2,payer,transaction,errorReason});
        return Response.json({error:'x'},{status,headers:receipt?{'Payment-Response':receipt}:{}});
    }
    const never={getTransactionReceipt:async()=>{throw new Error('must not reach');}};
    const missing={getTransactionReceipt:async({hash}:{hash:Hex})=>{throw new TransactionReceiptNotFoundError({hash});}};
    const replay=(answer:Response,client:Parameters<typeof createOutingPayment>[2]=never,held:Pending=pending)=>
        createOutingPayment(config,()=>answer,client).pay(job,held,()=>{throw new Error('must not sign or replace header');});
    test('only the 402 verdict on the payment itself is "not charged"',async()=>{
        await expect(replay(refusal(402,'delegation_rejected'))).rejects.toMatchObject({outcome:'not_charged'});
        await expect(replay(refusal(402,'invalid_transaction_state'))).rejects.toMatchObject({outcome:'not_charged'});
        // None of these looked at the earlier attempt: a hidden shop, a changed offer, a failed store, a lost settlement, an unread header.
        for(const answer of [refusal(404),refusal(409,'payment_identifier_conflict'),refusal(500),refusal(504,'settlement_pending'),refusal(402)])
            await expect(replay(answer)).rejects.toMatchObject({message:'payment_unresolved',outcome:'unknown',transaction:undefined});
    });
    test('an outage, a throttle and a request that never came back only say "not now"',async()=>{
        for(const answer of [refusal(503,'facilitator_not_ready'),refusal(503),refusal(429)])
            await expect(replay(answer)).rejects.toMatchObject({message:'payment_unresolved',outcome:'unavailable',transaction:undefined});
        for(const lost of [()=>{throw new Error('socket closed');},async()=>{throw new DOMException('timed out','TimeoutError');}])
            await expect(createOutingPayment(config,lost,never).pay(job,pending,()=>{})).rejects.toMatchObject({message:'payment_unresolved',outcome:'unavailable',transaction:undefined});
    });
    test('a named transaction, or a settlement claimed without one, is reported and never read as a refusal',async()=>{
        for(const answer of [refusal(504,'settlement_pending',tx),refusal(402,'settlement_reverted',tx),refusal(502,'vendor_not_credited',tx)])
            await expect(replay(answer)).rejects.toMatchObject({outcome:'unknown',transaction:tx});
        for(const answer of [refusal(409,'payment_identifier_settled'),refusal(500,'','',true),Response.json({ticket:null}),new Response('<html>',{status:200})])
            await expect(replay(answer)).rejects.toMatchObject({outcome:'settled'});
        await expect(replay(Response.json(resource),missing)).rejects.toMatchObject({outcome:'settled',transaction:tx});
    });
    test('a remembered transaction is proven or refuted by the chain when the ticket still does not come',async()=>{
        const held={...pending,broadcast:tx}, mined={getTransactionReceipt:async()=>({status:'success' as const,logs})};
        for(const answer of [refusal(504,'settlement_pending'),refusal(402,'delegation_rejected'),refusal(503)]) expect(await replay(answer,mined,held)).toBe(tx);
        const reverted={getTransactionReceipt:async()=>({status:'reverted' as const,logs:[]})};
        await expect(replay(refusal(402,'invalid_transaction_state'),reverted,held)).rejects.toMatchObject({outcome:'not_charged'});
        await expect(replay(refusal(500),reverted,held)).rejects.toMatchObject({outcome:'unknown',transaction:undefined});
        await expect(replay(refusal(503),reverted,held)).rejects.toMatchObject({outcome:'unavailable',transaction:undefined});
        await expect(replay(refusal(402,'delegation_rejected'),missing,held)).rejects.toMatchObject({outcome:'not_charged'});
        await expect(replay(refusal(503),missing,held)).rejects.toMatchObject({outcome:'unavailable',transaction:tx});
        // The chain is asked about it even when the seller cannot be.
        const silent=(client:Parameters<typeof createOutingPayment>[2])=>createOutingPayment(config,()=>{throw new Error('socket closed');},client).pay(job,held,()=>{});
        expect(await silent(mined)).toBe(tx);await expect(silent(missing)).rejects.toMatchObject({outcome:'unavailable',transaction:tx});
        // An RPC that cannot answer refutes nothing, and money that went elsewhere is not "not charged".
        const offline={getTransactionReceipt:async()=>{throw new Error('rpc down');}}, elsewhere={getTransactionReceipt:async()=>({status:'success' as const,logs:[]})};
        for(const client of [offline,elsewhere]) await expect(replay(refusal(402,'delegation_rejected'),client,held)).rejects.toMatchObject({outcome:'unknown',transaction:tx});
    });
});
