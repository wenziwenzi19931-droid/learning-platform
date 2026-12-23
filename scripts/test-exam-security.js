const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const dir=fs.mkdtempSync(path.join(__dirname,'lms-test-'));
for(const n of ['server.js','store.js','deepseek.js'])fs.copyFileSync(path.join(root,n),path.join(dir,n));
fs.mkdirSync(path.join(dir,'public'));
for(const n of ['index.html','i18n.js','i18n-extra.js'])fs.copyFileSync(path.join(root,'public',n),path.join(dir,'public',n));
const base='http://127.0.0.1:34895';
const env={...process.env, NODE_PATH:path.join(root,'node_modules'), HOST:'127.0.0.1', PORT:'34895', BACKUP_ON_START:'0'};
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
  const res=await request('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({account:'sample-admin',pwd:'temporary-other-password'})});assert.equal(res.status,200);
  const bad=await request('/api/change-password',{method:'POST',headers,body:JSON.stringify({oldPwd:'temporary-password-for-test',newPwd:'short'})});assert.equal(bad.status,400);
  const template=await request('/api/student-template',{headers:{authorization:'Bearer '+token}});assert.equal(template.status,200);const bytes=Buffer.from(await template.arrayBuffer());assert.ok(bytes.length>100);
  const form=new FormData();form.append('file',new Blob(['A sample lesson'],{type:'text/plain'}),'lesson.txt');const upload=await request('/api/upload',{method:'POST',headers:{authorization:'Bearer '+token},body:form});assert.equal(upload.status,200,await upload.text());
  const importForm=new FormData();importForm.append('file',new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),'students.xlsx');const imported=await request('/api/import-students',{method:'POST',headers:{authorization:'Bearer '+token},body:importForm});assert.equal(imported.status,200);const report=await imported.json();assert.equal(report.imported.length,0);assert.ok(report.skipped.length>0);
  const student=await put('s1',{account:'learner-one',jobNo:'learner-one',name:'Learner One',role:'student',adminId:'a1',department:'通用',pwd:'temporary-learner-password'});assert.equal(student.status,200,await student.text());
  const second=await put('s2',{account:'learner-two',jobNo:'learner-two',name:'Learner Two',role:'student',adminId:'a1',department:'通用',pwd:'temporary-learner-password'});assert.equal(second.status,200,await second.text());
  async function save(coll,id,obj){const r=await request('/api/'+coll+'/'+id,{method:'PUT',headers,body:JSON.stringify(obj)});assert.equal(r.status,200,await r.text());}
  await save('materials','m1',{title:'Example lesson',board:'通用',type:'文件',content:'A synthetic lesson',published:true});
  await save('quizzes','q1',{title:'Example quiz',board:'通用',examOnly:true,maxAttempts:5,referenceAnswer:'EXAM_REFERENCE_MARKER',questions:[{id:'question-1',type:'single',stem:'2 + 2?',options:['4',{text:'5',correct:true,notes:'EXAM_REFERENCE_MARKER'}],answer:0,analysis:'EXAM_REFERENCE_MARKER',points:100}]});
  await save('maps','t1',{title:'Example learning project',published:true,assignedTo:['s1'],stages:[{title:'First stage',materialIds:['m1'],quizIds:['q1','q2','q3']}]});
  async function signIn(account){const r=await request('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({account,pwd:'temporary-learner-password'})});assert.equal(r.status,200);return (await r.json()).token;}
  const studentToken=await signIn('learner-one'),otherToken=await signIn('learner-two');
  async function getAs(route,t){const r=await request(route,{headers:{authorization:'Bearer '+t}});assert.equal(r.status,200);return r.json();}
  const tasks1=await getAs('/api/tasks',studentToken),tasks2=await getAs('/api/tasks',otherToken);assert.ok(tasks1.some(t=>t.id==='t1'));assert.ok(!tasks2.some(t=>t.id==='t1'));
  assert.equal((await request('/api/dashboard',{headers:{authorization:'Bearer '+studentToken}})).status,403);
  assert.equal((await request('/api/dashboard')).status,401);
  const progress=await request('/api/material-progress',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+studentToken},body:JSON.stringify({materialId:'m1',completed:true})});assert.equal(progress.status,200);
  const boot=await getAs('/api/bootstrap',studentToken);assert.ok(boot.materialProgress.some(p=>p.materialId==='m1'&&p.completed));
  const problems=[];
  const studentQuiz=boot.quizzes.find(q=>q.id==='q1');
  if (studentQuiz && (studentQuiz.questions.some(q=>Object.hasOwn(q,'answer')) || JSON.stringify(studentQuiz).includes('EXAM_REFERENCE_MARKER'))) problems.push('student bootstrap exposes quiz answers before an exam');
  const exam=await request('/api/exam-submit',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+studentToken},body:JSON.stringify({quizId:'q1',answers:[1],score:100,full:100,detail:[]})});
  let examBody={};if (exam.ok) examBody=await exam.json();
  if (exam.ok && examBody.exam.score===100) problems.push('formal exam accepts a client-provided score');
  if (exam.ok && (examBody.exam.quizSnapshot.questions.some(q=>Object.hasOwn(q,'answer') || Object.hasOwn(q,'analysis')) || JSON.stringify(examBody).includes('EXAM_REFERENCE_MARKER'))) problems.push('exam response exposes answer or analysis');
  const after=await getAs('/api/bootstrap',studentToken);
  if (after.exams.some(e=>e.quizSnapshot && e.quizSnapshot.questions.some(q=>Object.hasOwn(q,'answer')))) problems.push('exam history exposes an answer');
  if (after.submissions.some(e=>e.quizSnapshot && e.quizSnapshot.questions.some(q=>Object.hasOwn(q,'answer')))) problems.push('submission history exposes an answer');
  if ((await getAs('/api/bootstrap',otherToken)).quizzes.some(q=>q.id==='q1')) problems.push('unassigned learner receives exam');
  const unauthorized=await request('/api/exam-submit',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+otherToken},body:JSON.stringify({quizId:'q1',answers:[0]})});
  if (unauthorized.status!==403) problems.push('unassigned learner can submit exam');
  for(const route of ['/api/submission','/api/ai-grade']) {
    const r=await request(route,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+studentToken},body:JSON.stringify({quizId:'q1',answers:[0],score:100,full:100})});
    if(r.status!==403) problems.push('exam accepted by '+route);
  }
  const modeChange=await request('/api/quizzes/q1',{method:'PUT',headers,body:JSON.stringify({title:'Example quiz',board:'通用',examOnly:false,questions:[]})});
  if(modeChange.status!==400) problems.push('existing exam type can change');
  await save('quizzes','practice',{title:'Practice',board:'通用',examOnly:false,questions:[{id:'p',type:'single',stem:'Practice question',options:['a','b'],answer:0,points:100}]});
  const practiceExam=await request('/api/exam-submit',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+studentToken},body:JSON.stringify({quizId:'practice',answers:[0]})});
  if(practiceExam.status!==400) problems.push('practice quiz accepted as formal exam');
  const practice=await request('/api/submission',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+studentToken},body:JSON.stringify({quizId:'practice',score:100,full:100,detail:[]})});
  if(practice.status!==200) problems.push('ordinary practice submission no longer works');
  assert.deepEqual(problems,[],problems.join('; '));
  console.log('PASS: tested exam answer redaction, score validation, assignment, and practice/exam separation');
 } finally {p.kill();await close(p);}
})().catch(e=>{console.error(e.stack);process.exitCode=1}).finally(()=>{fs.rmSync(dir,{recursive:true,force:true})});
