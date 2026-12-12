const evidenceDir=process.env.BROWSER_EVIDENCE_DIR??"evidence/final-card";
import {test,expect} from '@playwright/test';
import {makeLevelFixture} from '../../lib/fixture.ts';
import {base,ready,create,submit,remove,asNewClient,dummyTurnstileToken,type Session} from './support.ts';
import {translator} from '../../lib/i18n.ts';
import {PROTOCOL_VERSION} from '../../lib/contract.ts';

test('an anonymous visitor starts from the cover; there is no sign-in or account surface',async({browser})=>{
 const context=await browser.newContext({baseURL:base,locale:'zh-TW'}),page=await context.newPage();await ready(page);await expect(page.getByRole('button',{name:'開始觀察',exact:true})).toBeVisible();await expect(page.getByRole('link',{name:'使用 ChatGPT 登入開始',exact:true})).toHaveCount(0);expect(await page.content()).not.toMatch(/signin-with-chatgpt|ChatGPT 登入/);expect((await context.request.get('/api/account')).status()).toBe(404);expect(await(await context.request.get('/api/remembered')).json()).toEqual({found:false});await page.screenshot({path:evidenceDir+'/public-start.png'});await context.close();
});
test('the cover keeps the card and start action in view below the cafe toolbar', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'});
  await ready(page);
  for (const [width,height] of [[360,589],[375,616],[390,793],[768,973],[1024,717],[1366,717],[1440,849]]) {
    await page.setViewportSize({width,height});
    const card = page.getByTestId('holo-card');
    const action = page.getByRole('button',{name:'開始觀察',exact:true});
    await expect(card).toBeInViewport({ratio:1});
    await expect(action).toBeInViewport({ratio:1});
    const a = (await action.boundingBox())!;
    const c = (await card.boundingBox())!;
    expect(a.y >= c.y + c.height || a.x + a.width <= c.x).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('a sixth link from one IP within a minute gets a localized 429 and stays on the form',async({browser})=>{
 const t=translator('en'),context=await browser.newContext({baseURL:base,locale:'en'}),page=await context.newPage();await ready(page);const ip=await asNewClient(page),made:Session[]=[];
 try{
  for(let i=0;i<5;i++){const r=await context.request.post('/api/sessions',{headers:{Origin:base,'CF-Connecting-IP':ip,'CF-Turnstile-Response':dummyTurnstileToken},data:{protocolVersion:PROTOCOL_VERSION,nickname:'Limit Fixture'}});expect(r.status()).toBe(201);made.push(await r.json());}
  await page.getByRole('button',{name:t('開始觀察'),exact:true}).click();await page.locator('#nickname').fill('Limit Fixture');
  const next=page.waitForResponse(r=>r.url()===base+'/api/sessions'&&r.request().method()==='POST');await page.getByRole('button',{name:t('建立我的連結'),exact:true}).click();const response=await next;
  expect(response.status()).toBe(429);expect(response.headers()['retry-after']).toBe('60');
  await expect(page.locator('.inline-notice')).toHaveText('Too many attempts. Please wait a minute and try again.');await expect(page.locator('.app-root')).toHaveAttribute('data-stage','identity');
  await expect(page.getByRole('button',{name:t('建立我的連結'),exact:true})).toBeEnabled();
 }finally{for(const s of made)await context.request.delete('/api/sessions/'+s.id,{headers:{Authorization:'Bearer '+s.readToken,Origin:base}});await context.close();}
});
test('the browser that created the link opens the full report without any Email or marketing step',async({page,request})=>{
 await ready(page);const s=await create(page,'Report Fixture');await submit(page,request,s);await expect(page.locator('.report-details')).toBeVisible();await expect(page.locator('.delivery-details')).toHaveCount(0);await page.getByRole('button',{name:'關於這份觀察',exact:true}).click();await expect(page.getByText('帳戶與行銷偏好',{exact:true})).toHaveCount(0);await page.getByRole('button',{name:'關閉說明',exact:true}).click();await remove(page);
});
test('same device returns to last result without retest; another browser without the cookie finds nothing',async({page,context,browser,request})=>{
 await ready(page);const s=await create(page,'Remember Fixture');await submit(page,request,s);await expect.poll(async()=> (await(await context.request.get('/api/remembered')).json()).found).toBe(true);const cookies=await context.cookies(base+'/api/remembered');const remembered=cookies.find(c=>c.name==='agent_mbti_result')!;expect(remembered.httpOnly).toBe(true);expect(remembered.path).toBe('/api/remembered');const storage=await page.evaluate(()=>({local:{...localStorage},session:{...sessionStorage},cookies:document.cookie}));expect(JSON.stringify(storage.local)).not.toMatch(/readToken|writeToken|email|Remember Fixture|T001/);expect(storage.cookies).not.toContain('agent_mbti_result');expect(JSON.stringify(storage.session)).not.toContain(s.writeToken);const newTab=await context.newPage();await ready(newTab);await newTab.getByRole('button',{name:'打開上次的卡片',exact:true}).click();await expect(newTab.locator('.app-root')).toHaveAttribute('data-stage','reveal');await expect(newTab.locator('.card-code')).toHaveText('INTJ');await expect(newTab.locator('.card-level')).toHaveText('史詩');
 const other=await browser.newContext({baseURL:base});expect((await(await other.request.get(base+'/api/remembered')).json()).found).toBe(false);await other.close();await remove(newTab);expect((await(await context.request.get('/api/remembered')).json()).found).toBe(false);await newTab.close();
});
test('mobile pointer drag, keyboard rotation and reduced-motion retain complete card',async({browser})=>{
 for(const reduced of [false,true]){const context=await browser.newContext({baseURL:base,locale:'zh-TW',viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:reduced?'reduce':'no-preference'}),page=await context.newPage();await ready(page);const s=await create(page,'Mobile Fixture');await submit(page,context.request,s);const area=await page.locator('.final-card-area').boundingBox();
 expect(Math.abs(area!.x + area!.width / 2 - 195)).toBeLessThan(1);
 const card=page.getByTestId('holo-card');await card.evaluate(el=>el.scrollIntoView({block:'center'}));const box=(await card.boundingBox())!,cdp=await context.newCDPSession(page),before=await card.getAttribute('style');await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+box.width*.4,y:box.y+box.height*.6}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:box.x+box.width*.8,y:box.y+box.height*.3}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});if(reduced)expect(await card.evaluate(el=>getComputedStyle(el).transform)).toBe('none');else{await expect.poll(()=>card.getAttribute('style')).not.toBe(before);const second=await card.getAttribute('style');await card.press('ArrowRight');await expect.poll(()=>card.getAttribute('style')).not.toBe(second);}await page.getByRole('button',{name:'一般',exact:true}).click();await expect(page.locator('.card-front')).toHaveAttribute('data-art','/art/mbti/codex/intj-regular.webp');expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);await page.screenshot({path:evidenceDir+'/'+(reduced?'reduced-motion':'touch-drag')+'.png',fullPage:true});await remove(page);await context.close();}
});
test('a stored self-type is contrasted on the reveal card and never changes the measured type',async({page,request})=>{
 await ready(page);const s=await create(page,'阿星');await expect(page.getByRole('button',{name:'複製專屬指令',exact:true})).toBeVisible();
 expect((await request.put('/api/sessions/'+s.id,{headers:{Authorization:'Bearer '+s.readToken,Origin:base},data:{selfType:'INTJ'}})).status()).toBe(200);
 const payload=makeLevelFixture(s.nickname),picks=[{EI:'E',SN:'S',TF:'T',JP:'P'},{EI:'E',SN:'S',TF:'T',JP:'P'},{EI:'I',SN:'S',TF:'T',JP:'J'}] as const;payload.tasks=payload.tasks.slice(0,3).map((task,i)=>({...task,axes:picks[i]}));
 await submit(page,request,s,payload);await expect(page.locator('.card-code')).toHaveText('ESTP');await expect(page.locator('.card-code .lean-letter')).toHaveText(['E','P']);await expect(page.locator('.card-legend')).toHaveText('淡色＝傾向');await expect(page.locator('.card-tagline')).toHaveText('你以為你是 INTJ，帶 Agent 時是 ESTP');await expect(page.locator('.self-contrast')).toHaveText('你以為你是 INTJ，帶 Agent 時是 ESTP');await expect(page.locator('.card-front')).toHaveAttribute('data-art',/estp/);
 await page.evaluate(()=>document.fonts.ready);await page.locator('.final-screen').screenshot({animations:'disabled',path:'.eval/screens/reveal-self-contrast-zh-TW.png'});await remove(page);
});
test('waiting shows one genuine state; native approval, stale, expiry and explicit renewal remain actionable',async({page,request})=>{
 await ready(page);const s=await create(page,'Waiting Fixture');await expect(page.getByRole('button',{name:'複製專屬指令',exact:true})).toBeVisible();await expect(page.locator('.waiting-explanation')).toHaveCount(0);expect((await request.post('/api/collect/'+s.id+'/status',{headers:{Authorization:'Bearer '+s.writeToken},data:{sequence:1,phase:'awaiting_host_approval',approvalKind:'network'}})).status()).toBe(200);await expect(page.locator('.waiting-status')).toContainText('Agent 回報需要主機核准');await expect(page.locator('.waiting-explanation')).toContainText('連線');await page.clock.install();await page.clock.fastForward(91000);await expect(page.locator('.waiting-status')).toContainText('暫時沒有新的進度');await page.clock.fastForward(31*60000);await expect(page.getByRole('button',{name:'沿用分析，換新連結',exact:true})).toBeVisible();await page.getByRole('button',{name:'沿用分析，換新連結',exact:true}).click();await page.clock.setSystemTime(new Date());await page.getByRole('button',{name:'建立我的連結',exact:true}).click();await expect(page.locator('.app-root')).toHaveAttribute('data-stage','instructions');expect(await page.locator('.instruction-box').inputValue()).toContain('新目的地需要使用者明確同意後才能送出');await page.getByRole('button',{name:'關於這份觀察',exact:true}).click();await page.getByRole('button',{name:'結束觀察並刪除資料',exact:true}).click();await expect(page.locator('.app-root')).toHaveAttribute('data-stage','cover');
});
test('share prepares full PNG, blocks repeated launch and falls back without posting',async({page,request})=>{
 await ready(page);const s=await create(page,'Share Fixture');await submit(page,request,s);await page.evaluate(()=>{const w=window as unknown as {shared:Array<{type:string;size:number;text:string}>;finishShare:()=>void};w.shared=[];Object.defineProperty(navigator,'canShare',{configurable:true,value:(d:ShareData)=>d.files?.[0]?.type==='image/png'});Object.defineProperty(navigator,'share',{configurable:true,value:(d:ShareData)=>{w.shared.push({type:d.files![0].type,size:d.files![0].size,text:d.text!});return new Promise<void>(resolve=>{w.finishShare=resolve;});}});});await page.getByRole('button',{name:'分享卡片',exact:true}).click();const share=page.getByRole('button',{name:'分享這個尺寸',exact:true});await expect(share).toBeEnabled();await share.click();await expect(share).toBeDisabled();expect(await page.evaluate(()=>(window as unknown as {shared:unknown[]}).shared.length)).toBe(1);await page.evaluate(()=>(window as unknown as {finishShare:()=>void}).finishShare());await expect(share).toBeEnabled();await expect(page.getByRole('dialog')).toContainText('已交給系統分享選單。');await page.evaluate(()=>Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>false}));const download=page.waitForEvent('download');await share.click();await(await download).saveAs(evidenceDir+'/share-fallback.png');await expect(page.locator('.app-root')).toHaveAttribute('data-stage','reveal');await page.getByRole('button',{name:'關閉分享',exact:true}).click();await remove(page);
});
