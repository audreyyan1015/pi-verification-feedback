from pathlib import Path
import ast,csv,difflib,hashlib,io,json
root=Path(__file__).resolve().parent;out=root/'evidence/ablation-run01'
s=json.loads((out/'summary.json').read_text());results=json.loads((out/'results.json').read_text());p=json.loads((out/'protocol.json').read_text())
assert s['status'] in ('completed','completed_with_errors') and s['recordedGroups']==27
case_names={'order':'顺序错误','leading_zero':'前导零丢失','empty_zero':'零金额误判为空'}
methods={'none':'直接结束','generic':'笼统失败','counterexample':'具体反例'}
checks={'planned_runs':27,'actual_records':len(results),'live_calls':0,'generic_context_has_no_details':True,'same_first_code':True,'scores_match_code':True}
diagnostics=[];csvrows=[]
for case in case_names:
 for repeat in range(1,4):
  codes=[];replies=[];inputs=[]
  for mode in methods:
   ident=f'{case}/repeat-{repeat:02d}/{mode}';d=out/ident;r=results[ident]
   first=(d/'submission-01/code.py').read_bytes();final=(d/'solution.py').read_bytes()
   codes.append(hashlib.sha256(first).hexdigest());replies.append(r['firstReplySha256']);inputs.append(r['initialProviderInputSha256'])
   score=json.loads((d/'score.json').read_text()); assert score['candidate_sha256']==hashlib.sha256(final).hexdigest()
   assert score['passed']==r['final']['passed']
   calls=json.loads((d/'calls.json').read_text());checks['live_calls']+=sum(c['origin']=='live' for c in calls)
   for req in d.glob('*-live-request.json'):
    context=json.loads(req.read_text())['context'];toolmsgs=[m for m in context['messages'] if m['role']=='toolResult']
    assert all('details' not in m for m in toolmsgs)
    if mode=='generic':
     text=toolmsgs[-1]['content'];expected='The submitted code did not pass the public verification check.\nCorrect the code using this test result and submit the complete Python module again.'
     assert text==[{'type':'text','text':expected}]
   diff=''.join(difflib.unified_diff(first.decode().splitlines(True),final.decode().splitlines(True),fromfile='submission-01/code.py',tofile='solution.py'))
   (d/'repair.diff').write_text(diff)
   same_ast=ast.dump(ast.parse(first.decode()))==ast.dump(ast.parse(final.decode()))
   diagnostics.append({'id':ident,'same_python_ast':same_ast,'passed':score['passed'],'failed':[x['id'] for x in score['results'] if not x['passed']]})
   csvrows.append([case_names[case],repeat,methods[mode],r['provenance'],r['first']['passed'],score['passed'],r['repairSubmissions'],r['liveCalls'],r['gateDecision'],r['status']])
  assert len(set(codes))==len(set(replies))==len(set(inputs))==1
assert checks['live_calls']==s['liveCalls']
checks['protocol_source_hashes_match']=all(hashlib.sha256((root/f).read_bytes()).hexdigest()==v for f,v in p['sourceSha256'].items())
assert checks['protocol_source_hashes_match']
(out/'audit.json').write_text(json.dumps({'checks':checks,'diagnostics':diagnostics},ensure_ascii=False,indent=2))
buf=io.StringIO();w=csv.writer(buf);w.writerow(['错误类型','重复','处理方式','来源','初始通过项','最终通过项','修正提交次数','真实API次数','工具决策','运行状态']);w.writerows(csvrows);(root/'补充实验逐次结果.csv').write_text('\ufeff'+buf.getvalue(),encoding='utf8')
lines=['# 三类故障与反馈方式对照：实测记录','', '本轮共 27 次流程运行，三个错误类型、三个处理方式、各三次重复。首份代码固定；两个反馈组后续修正由真实模型调用生成。每次执行全部 18 项检查。','', '| 错误类型 | 直接结束 | 笼统失败 | 具体反例 |','|---|---:|---:|---:|']
for case in case_names:lines.append('| '+case_names[case]+' | '+' | '.join(f"{s['byCase'][case][m]['taskSuccesses']}/3" for m in methods)+' |')
lines+=['| 合计 | '+' | '.join(f"{s['byCondition'][m]['taskSuccesses']}/9" for m in methods)+' |','','表内为通过全部 18 项的次数。顺序错误来源于真实模型输出；另两类为已通过检查的真实生成程序中的单处受控变异。','','## 模型调用与修正次数','', '| 处理方式 | 真实调用 | 修正提交 | 运行异常 |','|---|---:|---:|---:|']
for mode in methods:
 r=s['byCondition'][mode];lines.append(f"| {methods[mode]} | {r['liveCalls']} | {r['repairSubmissions']} | {r['errorRuns']} |")
u=s['usage'];lines+=['',f"本轮共新增 {s['liveCalls']} 次真实模型调用。输入与缓存读取合计 {u['input']+u['cacheRead']:,} tokens，输出 {u['output']:,} tokens。完整调用用量见 summary.json。",'', '## 逐次记录','', '| 错误类型 | 重复 | 处理方式 | 初始 | 最终 | 修正提交 | 决策 |','|---|---:|---|---:|---:|---:|---|']
for row in csvrows:lines.append(f'| {row[0]} | {row[1]} | {row[2]} | {row[4]}/18 | {row[5]}/18 | {row[6]} | {row[8]} |')
lines+=['','## 读取证据','', '`evidence/ablation-run01/<错误类型>/repeat-<编号>/<反馈方式>/` 保存每次的请求、回复、事件、源码与评分。`repair.diff` 对比初始和最终程序，`audit.json` 核对代码哈希与反馈内容。','','两个反馈组使用相同验证和两次提交上限；generic 的实际模型请求只包含笼统失败通知，counterexample 增加具体输入和实际、预期输出。测试详情保存在日志，未通过 details 字段传入模型。','','每种处理的分母固定为计划的 9 次，不排除失败。三次温度 0 重复观察同一固定条件下的一致性；它们来自同一任务的三个错误类型。']
(root/'补充实验结果.md').write_text('\n'.join(lines)+'\n')
print(json.dumps({'checks': checks, 'successes': {k: v['taskSuccesses'] for k,v in s['byCondition'].items()}},ensure_ascii=False,indent=2))
