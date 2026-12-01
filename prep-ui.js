(() => {
  const root = document.getElementById('prepControls');
  if (!root) return;
  root.innerHTML = `
    <details><summary>面前准备</summary><form>
      <label>准备内容 <select name="type"><option value="questions">预测题与作答要点</option>
        <option value="plan">练习计划</option></select></label>
      <label>岗位说明或备考重点（选填）<textarea name="focus" maxlength="2400"
        placeholder="例如：后端工程师，重点练习高并发项目经历"></textarea></label>
      <label data-prep="amount">预测题数 <select name="amount">
        <option>3</option><option selected>5</option><option>8</option></select></label>
      <label data-prep="days" hidden>计划天数 <select name="days">
        <option>1</option><option selected>3</option><option>7</option></select></label>
      <p>如需结合简历，请先在上方资料设置中启用个人背景。</p>
      <button type="submit">生成准备材料</button>
      <button type="button" data-prep="view" hidden>查看问答台</button>
      <span data-prep="status" role="status"></span>
    </form></details>`;
  const form = root.querySelector('form');
  const field = name => form.elements.namedItem(name);
  const part = name => root.querySelector('[data-prep="' + name + '"]');
  const submit = form.querySelector('[type="submit"]');
  field('type').onchange = () => {
    const plan = field('type').value === 'plan';
    part('amount').hidden = plan;
    part('days').hidden = !plan;
  };
  part('view').onclick = () => document.querySelector('#views [data-view="desk"]')?.click();
  form.onsubmit = async event => {
    event.preventDefault();
    const goal = field('type').value === 'plan'
      ? '设计 ' + field('days').value + ' 天的面试练习计划。列出每日目标、实际练习题、练习方法和可检验的完成标准。'
      : '预测 ' + field('amount').value + ' 道面试题，逐题给出考察点、作答要点和可能的追问。';
    const focus = field('focus').value.trim();
    const prompt = '请结合提供的目标岗位和候选人资料，' + goal +
      '仅引用资料中已有的经历，缺少信息时给出可供本人补充的提示。' +
      (focus ? '\n补充的岗位说明或备考重点：\n' + focus : '');
    submit.disabled = true;
    part('view').hidden = false; part('status').textContent = '正在生成，可在问答台查看进度。';
    try {
      const result = await window.interview.ask(prompt, 'prep');
      if (!result?.ok) throw new Error(result?.error || '生成失败，请重试');
      part('status').textContent = '准备材料已生成，请前往问答台查看。';
    } catch (error) { part('status').textContent = error.message; }
    finally { submit.disabled = false; }
  };
})();
