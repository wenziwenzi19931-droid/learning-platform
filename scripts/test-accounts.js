const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const dir=fs.mkdtempSync(path.join(__dirname,'lms-test-'));
for(const n of ['server.js','store.js','deepseek.js'])fs.copyFileSync(path.join(root,n),path.join(dir,n));
fs.mkdirSync(path.join(dir,'public'));
for(const n of ['index.html','i18n.js','i18n-extra.js'])fs.copyFileSync(path.join(root,'public',n),path.join(dir,'public',n));
function minimalPdf(){
 const stream='BT /F1 24 Tf 20 100 Td (Hello PDF) Tj ET';
 const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'\nendstream'];
 let pdf='%PDF-1.4\n';const offsets=[0];for(let i=0;i<objs.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+' 0 obj\n'+objs[i]+'\nendobj\n';}
 const start=Buffer.byteLength(pdf);pdf+='xref\n0 '+(objs.length+1)+'\n0000000000 65535 f \n';for(const o of offsets.slice(1))pdf+=String(o).padStart(10,'0')+' 00000 n \n';pdf+='trailer\n<< /Size '+(objs.length+1)+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n';return Buffer.from(pdf);
}
const base='http://127.0.0.1:34892';
const env={...process.env, NODE_PATH:path.join(root,'node_modules'), HOST:'127.0.0.1', PORT:'34892', BACKUP_ON_START:'0'};
delete env.BOOTSTRAP_ADMIN_ACCOUNT;delete env.BOOTSTRAP_ADMIN_PASSWORD;for(const k of ['DEEPSEEK_API_KEY','QWEN_API_KEY','DASHSCOPE_API_KEY','DOUBAO_API_KEY','ARK_API_KEY','VOLCENGINE_API_KEY'])delete env[k];
function start(e){return spawn(process.execPath,['server.js'],{cwd:dir,env:e,stdio:'ignore'});}
function close(p){return new Promise(r=>{if(p.exitCode!==null)return r(p.exitCode);p.once('exit',r);});}
async function request(route,opt){return fetch(base+route,opt)}
(async()=>{
 let p=start(env);assert.notEqual(await close(p),0,'missing bootstrap credentials must fail');
 p=start({...env,BOOTSTRAP_ADMIN_ACCOUNT:'test-admin',BOOTSTRAP_ADMIN_PASSWORD:'temporary-password-for-test'});
 try {
  let ok=false;for(let i=0;i<80;i++){try{if((await request('/api/health')).ok){ok=true;break}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ok,'server failed to start');
  const login=await request('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({account:'test-admin',pwd:'temporary-password-for-test'})});assert.equal(login.status,200);const token=(await login.json()).token;
  const headers={'content-type':'application/json',authorization:'Bearer '+token};
  async function put(id,obj){return request('/api/users/'+id,{method:'PUT',headers,body:JSON.stringify(obj)});}
  assert.equal((await put('a1',{account:'sample-admin',jobNo:'sample-admin',name:'Demo',role:'admin'})).status,400);
  assert.equal((await put('a1',{account:'sample-admin',jobNo:'sample-admin',name:'Demo',role:'admin',pwd:'short'})).status,400);
  const valid=await put('a1',{account:'sample-admin',jobNo:'sample-admin',name:'Demo',role:'admin',pwd:'temporary-other-password'});assert.equal(valid.status,200,await valid.text());
  const res=await request('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({account:'sample-admin',pwd:'temporary-other-password'})});assert.equal(res.status,200);const otherAdminToken=(await res.json()).token;
  const bad=await request('/api/change-password',{method:'POST',headers,body:JSON.stringify({oldPwd:'temporary-password-for-test',newPwd:'short'})});assert.equal(bad.status,400);
  const template=await request('/api/student-template',{headers:{authorization:'Bearer '+token}});assert.equal(template.status,200);const bytes=Buffer.from(await template.arrayBuffer());assert.ok(bytes.length>100);
  const form=new FormData();form.append('file',new Blob(['A sample lesson'],{type:'text/plain'}),'lesson.txt');const upload=await request('/api/upload',{method:'POST',headers:{authorization:'Bearer '+token},body:form});assert.equal(upload.status,200,await upload.text());
  const pdfForm=new FormData();pdfForm.append('file',new Blob([minimalPdf()],{type:'application/pdf'}),'sample.pdf');
  const uploadedPdf=await request('/api/upload',{method:'POST',headers:{authorization:'Bearer '+token},body:pdfForm});assert.equal(uploadedPdf.status,200);const pdfData=await uploadedPdf.json();assert.ok(pdfData.extractedText.includes('Hello PDF'),pdfData.textStatus);
  const importForm=new FormData();importForm.append('file',new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),'students.xlsx');const imported=await request('/api/import-students',{method:'POST',headers:{authorization:'Bearer '+token},body:importForm});assert.equal(imported.status,200);const report=await imported.json();assert.equal(report.imported.length,0);assert.ok(report.skipped.length>0);
  const student=await put('s1',{account:'learner-one',jobNo:'learner-one',name:'Learner One',role:'student',adminId:'a1',department:'通用',pwd:'temporary-learner-password'});assert.equal(student.status,200,await student.text());
  const second=await put('s2',{account:'learner-two',jobNo:'learner-two',name:'Learner Two',role:'student',adminId:'a1',department:'通用',pwd:'temporary-learner-password'});assert.equal(second.status,200,await second.text());
  async function save(coll,id,obj){const r=await request('/api/'+coll+'/'+id,{method:'PUT',headers,body:JSON.stringify(obj)});assert.equal(r.status,200,await r.text());}
  await save('materials','m1',{title:'Example lesson',board:'通用',type:'文件',content:'A synthetic lesson',published:true});
  await save('quizzes','q1',{title:'Example quiz',board:'通用',examOnly:true,maxAttempts:5,questions:[{id:'question-1',type:'single',stem:'2 + 2?',options:['4','5'],answer:0,points:100}]});
  const publicationFixture={title:'Publication fixture',published:false,assignedTo:['s1'],stages:[{title:'Stage',materialIds:['m1']}]};
  const createdPublication=await request('/api/tasks/t-publish',{method:'PUT',headers,body:JSON.stringify(publicationFixture)});
  assert.equal(createdPublication.status,200);const savedPublication=await createdPublication.json();
  const publishResponse=await request('/api/tasks/t-publish',{method:'PUT',headers,body:JSON.stringify({...savedPublication,published:true})});
  assert.equal(publishResponse.status,200);assert.equal((await publishResponse.json()).published,true);
  const unpublishResponse=await request('/api/tasks/t-publish',{method:'PUT',headers,body:JSON.stringify({...savedPublication,published:false})});
  assert.equal(unpublishResponse.status,200);assert.equal((await unpublishResponse.json()).published,false);
  await save('maps','t1',{title:'Example learning project',published:true,assignedTo:['s1'],stages:[{title:'First stage',materialIds:['m1'],quizIds:['q1','q2','q3','q4']}]});
  await save('taskReports','report-fixture',{taskId:'t1',title:'Existing project report'});
  const rejectedProjectUpdate=await request('/api/tasks/t1',{method:'PUT',headers,body:JSON.stringify({title:'Invalid project update',published:true,assignedTo:['s1'],stages:[]})});
  assert.equal(rejectedProjectUpdate.status,400);
  const afterRejectedUpdate=await (await request('/api/bootstrap',{headers})).json();
  assert.ok(afterRejectedUpdate.taskReports.some(r=>r.id==='report-fixture'),'a rejected project update removed its existing report');
  assert.equal(afterRejectedUpdate.maps.find(m=>m.id==='t1').title,'Example learning project');
  const lockedUpdate=await request('/api/tasks/t1',{method:'PUT',headers,body:JSON.stringify({...afterRejectedUpdate.maps.find(m=>m.id==='t1'),title:'Changed locked project'})});
  assert.equal(lockedUpdate.status,409);
  const afterLockedUpdate=await (await request('/api/bootstrap',{headers})).json();
  assert.ok(afterLockedUpdate.taskReports.some(r=>r.id==='report-fixture'),'a locked project update removed its existing report');
  async function signIn(account){const r=await request('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({account,pwd:'temporary-learner-password'})});assert.equal(r.status,200);return (await r.json()).token;}
  const studentToken=await signIn('learner-one'),otherToken=await signIn('learner-two');
  async function getAs(route,t){const r=await request(route,{headers:{authorization:'Bearer '+t}});assert.equal(r.status,200);return r.json();}
  const tasks1=await getAs('/api/tasks',studentToken),tasks2=await getAs('/api/tasks',otherToken);assert.ok(tasks1.some(t=>t.id==='t1'));assert.ok(!tasks2.some(t=>t.id==='t1'));
  assert.equal((await request('/api/dashboard',{headers:{authorization:'Bearer '+studentToken}})).status,403);
  assert.equal((await request('/api/dashboard')).status,401);
  const progress=await request('/api/material-progress',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+studentToken},body:JSON.stringify({materialId:'m1',completed:true})});assert.equal(progress.status,200);
  const boot=await getAs('/api/bootstrap',studentToken);assert.ok(boot.materialProgress.some(p=>p.materialId==='m1'&&p.completed));
  async function exam(body){return request('/api/exam-submit',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+studentToken},body:JSON.stringify(body)});}
  await save('packages','p1',{title:'Exam package',board:'通用',items:[{type:'文件',ref:'m1'},{type:'试题',ref:'q1'}]});
  const forged=await request('/api/progress',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+studentToken},body:JSON.stringify({pkgId:'p1',studied:true,defeated:true,score:100})});assert.equal(forged.status,403);
  const missing=await exam({quizId:'q1',score:100,full:100});assert.equal(missing.status,400);
  const wrong=await exam({quizId:'q1',answers:[1],score:100,full:100});assert.equal(wrong.status,200);assert.equal((await wrong.json()).exam.score,0);
  const right=await exam({quizId:'q1',answers:[0],score:0,full:1});assert.equal(right.status,200);assert.equal((await right.json()).exam.score,100);
  await save('quizzes','q2',{title:'More example questions',board:'通用',examOnly:true,maxAttempts:5,questions:[{id:'multi',type:'multi',stem:'Choose values',options:['a','b','c'],answer:[0,2],points:60},{id:'essay',type:'essay',stem:'Describe',answer:'test answer',points:40}]});
  const part=await exam({quizId:'q2',answers:[[0],'']});assert.equal(part.status,200);const partResult=await part.json();assert.equal(partResult.exam.score,24);assert.equal(partResult.exam.full,100);
  const invalid=await exam({quizId:'q2',answers:[[0,0],'']});assert.equal(invalid.status,400);
  await save('quizzes','q3',{title:'Limited attempts',board:'通用',examOnly:true,maxAttempts:1,questions:[{id:'limited',type:'single',stem:'Choose',options:['yes','no'],answer:0,points:100}]});
  const concurrent=await Promise.all([exam({quizId:'q3',answers:[0]}),exam({quizId:'q3',answers:[0]})]);
  assert.equal(concurrent.filter(r=>r.status===200).length,1);assert.ok(concurrent.some(r=>r.status===403||r.status===409));
  await save('quizzes','q4',{title:'Default attempt limit',board:'通用',examOnly:true,questions:[{id:'q4a',type:'single',stem:'Choose',options:['yes','no'],answer:0,points:100}]});
  assert.equal((await exam({quizId:'q4',answers:[0]})).status,200);assert.equal((await exam({quizId:'q4',answers:[0]})).status,403);
  const forceDelete=(body,t=token)=>request('/api/maps/t1',{method:'DELETE',headers:{'content-type':'application/json',authorization:'Bearer '+t},body:JSON.stringify(body)});
  assert.equal((await forceDelete({force:1,pw:'wrong-password'})).status,403);
  assert.equal((await forceDelete({force:1,pw:'temporary-password-for-test'},studentToken)).status,403);
  assert.equal((await forceDelete({force:1,pw:'temporary-other-password'},otherAdminToken)).status,403);
  assert.equal((await request('/api/maps/t1?force=1',{method:'DELETE',headers})).status,403);
  assert.equal((await request('/api/maps/t1?force=1&pw='+encodeURIComponent('temporary-password-for-test'),{method:'DELETE',headers})).status,403);
  assert.ok((await getAs('/api/bootstrap',token)).maps.some(m=>m.id==='t1'),'failed force delete removed the project');
  assert.equal((await forceDelete({force:1,pw:'temporary-password-for-test'})).status,200);
  assert.ok(!(await getAs('/api/bootstrap',token)).maps.some(m=>m.id==='t1'),'authorized force delete did not remove the project');
  await save('maps','t-rate',{title:'Force-delete rate limit fixture',published:false,stages:[]});
  const rateDelete=body=>request('/api/maps/t-rate',{method:'DELETE',headers,body:JSON.stringify(body)});
  for(let i=0;i<5;i++)assert.equal((await rateDelete({force:1,pw:'wrong-password'})).status,403);
  const limited=await rateDelete({force:1,pw:'temporary-password-for-test'});assert.equal(limited.status,429);assert.ok(Number(limited.headers.get('retry-after'))>0);
  assert.ok((await getAs('/api/bootstrap',token)).maps.some(m=>m.id==='t-rate'),'rate-limited force delete removed the project');
  console.log('PASS: initialization, account rules, uploads, import, permissions, force-delete confirmation, progress, and exam grading');
 } finally {p.kill();await close(p);}
})().catch(e=>{console.error(e.stack);process.exitCode=1}).finally(()=>{fs.rmSync(dir,{recursive:true,force:true})});
