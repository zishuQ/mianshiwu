const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLibrary, readResume } = require('./library');

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interview-library-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('岗位与个人资料依照选择进入提示词，题库可检索、编辑、严格匹配', async t => {
  const dir = workspace(t), lib = createLibrary(dir);
  const file = path.join(dir, 'resume.md');
  fs.writeFileSync(file, '我负责过项目发布和桌面开发。');
  await lib.importResume(file);
  lib.saveProfile({ role: '开发工程师', background: '开源项目', include: false });
  const card = lib.saveCard({ question: '项目如何发布？', answer: '先做集成测试，再生成安装包。' });
  assert.equal(lib.search('安装包')[0].id, card);
  assert.doesNotMatch(lib.context('项目如何发布').context, /桌面开发/);
  assert.equal(lib.context('项目如何发布').exactAnswer, '先做集成测试，再生成安装包。');
  lib.saveProfile({ role: '开发工程师', background: '开源项目', include: true });
  const context = lib.context('请介绍项目发布流程').context;
  for (const expected of ['开发工程师', '开源项目', '桌面开发', '集成测试']) assert.ok(context.includes(expected));
  lib.saveCard({ id: card, question: '项目如何发布？', answer: '用 CI 发布。' });
  assert.equal(lib.context('项目如何发布').exactAnswer, '用 CI 发布。');
  lib.deleteCard(card); lib.removeResume();
  assert.equal(lib.summary().profile.resumeLength, 0);
  assert.equal(lib.context('项目如何发布').exactAnswer, '');
});

test('切换会话时在途回答仍归原会话，删除会话后迟到的回答不会重新创建它', t => {
  const dir = workspace(t), lib = createLibrary(dir);
  const a = lib.context('A?').sessionId;
  const b = lib.newSession('另一场面试');
  lib.record(a, 'A?', 'answer A');
  assert.deepEqual(lib.context('B?').messages, []);
  lib.activate(a);
  assert.deepEqual(lib.context('A followup').messages.map(m => m.content), ['A?', 'answer A']);
  assert.match(lib.sessionMarkdown(a), /answer A/);
  const reloaded = createLibrary(dir);
  assert.equal(reloaded.summary().active, a);
  reloaded.removeSession(a);
  assert.equal(reloaded.record(a, 'late', 'late'), false);
  assert.deepEqual(reloaded.summary().sessions.map(s => s.id), [b]);
});

test('批量导入去重且错误不会部分保存，可调检索条数', async t => {
  const dir = workspace(t);
  const lib = createLibrary(dir);
  const file = path.join(dir, 'questions.md');
  fs.writeFileSync(file, '## 缓存命中\n统计比例\n问：缓存失效\n答：按计划过期');
  assert.deepEqual(await lib.importCards(file), {added:2, skipped:0});
  assert.deepEqual(await lib.importCards(file), {added:0, skipped:2});
  lib.setRetrieval(1);
  assert.equal(lib.context('缓存').context.split('个人题库：').length - 1, 1);
  lib.setRetrieval(10);
  assert.equal(lib.context('缓存').context.split('个人题库：').length - 1, 2);
  assert.throws(() => lib.setRetrieval(11), /1 到 10/);
  const json = path.join(dir, 'questions.json');
  fs.writeFileSync(json, JSON.stringify([{question:'C++',answer:'甲'},{question:'C#',answer:'乙'}]));
  assert.equal((await lib.importCards(json)).added, 2);
  fs.writeFileSync(json, JSON.stringify([{question:'数据迁移',answer:'测试'},{question:'缺少答案'}]));
  await assert.rejects(lib.importCards(json));
  assert.equal(lib.context('数据迁移').exactAnswer, '');
});
test('复盘与选中会话绑定，长记录标注节选且不向下一轮反馈复盘文本', t => {
  const lib = createLibrary(workspace(t));
  const id = lib.newSession('阶段一');
  for (let i=0; i<32; i++) lib.record(id, '问题' + i, '回答'.repeat(1000));
  const other = lib.newSession('阶段二');
  const {text,sessionId,messages} = lib.reviewInput(id);
  assert.equal(sessionId, id);
  assert.deepEqual(messages, []);
  assert.match(text, /节选/);
  assert.ok(Array.from(text).length <= 8000);
  assert.ok(text.includes('问题31'));
  lib.saveReview(id, '个性化复盘');
  assert.match(lib.sessionMarkdown(id), /个性化复盘/);
  assert.doesNotMatch(lib.reviewInput(id).text, /个性化复盘/);
  assert.throws(() => lib.reviewInput(other), /没有问答/);
  const bank = lib.summary().practiceBank;
  for (const role of ['产品','技术','运营','通用']) assert.ok(bank[role].length >= 3);
});
test('从真实 DOCX 和 PDF 文件读取文字', async t => {
  const dir = workspace(t);
  const zip = new (require('jszip'))();
  zip.file('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>简历项目 ABC</w:t></w:r></w:p></w:body></w:document>');
  const docx = path.join(dir, 'resume.docx');
  fs.writeFileSync(docx, await zip.generateAsync({ type: 'nodebuffer' }));
  assert.match(await readResume(docx), /简历项目 ABC/);

  const stream = 'BT /F1 14 Tf 10 20 Td (Project ABC) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /MediaBox [0 0 300 300] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream'];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((value, index) => { offsets.push(pdf.length); pdf += (index+1) + ' 0 obj\n' + value + '\nendobj\n'; });
  const start = pdf.length;
  pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map(n => String(n).padStart(10,'0') + ' 00000 n \n').join('');
  pdf += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
  const file = path.join(dir, 'resume.pdf');
  fs.writeFileSync(file, pdf, 'ascii');
  assert.match(await readResume(file), /Project ABC/);
});
