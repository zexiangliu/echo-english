// Selection and preview for assembly. Original recordings are never modified.
(function(root){
  const recordingSelection=()=>typeof module!=='undefined'?require('./selection.js'):root.EchoSelection;
  function buildRows(takes,duration,saved=[],api=root.EchoAudioExport){
    const voices=takes.filter(t=>t.capture==='vocal' && !t.withBacking && t.speed===1);
    if(!voices.length)throw Error(takes.some(t=>t.capture==='vocal' && !t.withBacking)?'请先录制 1× 独立人声，再选择片段合成。':'还没有可合成的独立人声。旧版混合录音无法单独提取人声，请重新录音。');
    const automatic=api.plan(voices,duration);
    const ranges=voices.map(t=>({take:t,start:Math.max(0,t.start),end:Math.min(duration,t.end,Number.isFinite(t.capturedEnd)?t.capturedEnd:t.end)})).filter(r=>r.end>r.start);
    const points=[...new Set([0,duration,...ranges.flatMap(r=>[r.start,r.end])])].sort((a,b)=>a-b);
    const rows=[];
    for(let i=0;i<points.length-1;i++){
      const start=points[i],end=points[i+1];
      const candidates=ranges.filter(r=>r.start<=start && r.end>=end).map(r=>r.take).sort((a,b)=>b.createdAt-a.createdAt || b.id.localeCompare(a.id));
      const autoId=automatic.segments.find(s=>s.start<=start && s.end>=end)?.take.id || null;
      const previous=Array.isArray(saved)?saved.find(s=>s && Number.isFinite(s.start) && Number.isFinite(s.end) && s.start<=start && s.end>=end):null;
      const valid=previous && (previous.choice==='auto' && autoId || candidates.some(t=>t.id===previous.choice));
      rows.push({start,end,candidates,autoId,choice:valid?previous.choice:autoId?'auto':candidates[0]?.id || 'auto',enabled:previous?.enabled===false?false:valid?true:!!autoId,adjustments:Array.isArray(previous?.adjustments)?previous.adjustments.filter(a=>a && candidates.some(t=>t.id===a.takeId)).map(a=>({takeId:a.takeId,...api.segmentAdjustment(a)})):[]});
    }
    return rows;
  }
  // Presentation only: never round, trim or rewrite the underlying selections.
  function groupRows(rows,takes,cues=[]){
    const usable=takes.filter(t=>t.capture==='vocal' && !t.withBacking && t.speed===1);
    const lyrics=cues.filter(c=>Number.isFinite(c.start) && Number.isFinite(c.end) && c.end>c.start);
    const snap=(value,edge)=>{
      const nearby=lyrics.map(c=>c[edge]).filter(n=>Math.abs(n-value)<=0.75);
      return nearby.length?nearby.reduce((a,b)=>Math.abs(a-value)<=Math.abs(b-value)?a:b):value;
    };
    const paragraphs=new Map();
    for(const take of usable){
      const key=take.cueKey || `${take.start}:${take.end}`,previous=paragraphs.get(key);
      paragraphs.set(key,{start:Math.min(previous?.start ?? Infinity,take.start),end:Math.max(previous?.end ?? -Infinity,take.end)});
    }
    const starts=new Map(),ends=new Map();
    for(const t of paragraphs.values()){
      // Starts preceding a lyric belong to that lyric's paragraph, not a new card.
      const start=snap(t.start,'start'),end=snap(t.end,'end');
      starts.set(start,Math.min(starts.get(start) ?? Infinity,t.start));
      ends.set(end,Math.max(ends.get(end) ?? -Infinity,t.end));
    }
    const points=[rows[0]?.start,...rows.map(r=>r.end)];
    const breaks=new Set([0,rows.length]);
    for(const anchor of [...starts.values(),...ends.values()]){
      let closest=0;
      for(let i=1;i<points.length;i++)if(Math.abs(points[i]-anchor)<Math.abs(points[closest]-anchor))closest=i;
      breaks.add(closest);
    }
    const indices=[...breaks].sort((a,b)=>a-b),groups=[];
    for(let i=0;i<indices.length-1;i++){
      const members=rows.slice(indices[i],indices[i+1]);if(!members.length)continue;
      const start=members[0].start,end=members.at(-1).end;
      const candidates=[...new Map(members.flatMap(r=>r.candidates).map(t=>[t.id,t])).values()].sort((a,b)=>b.createdAt-a.createdAt || b.id.localeCompare(a.id));
      const matching=lyrics.map((c,index)=>({c,index})).filter(({c})=>c.start<end-0.001 && c.end>start+0.001);
      const label=matching.length?`第 ${matching[0].index+1}${matching.length>1?`–${matching.at(-1).index+1}`:''} 句`:'';
      groups.push({start,end,members,candidates,label});
    }
    // Hide tiny uncovered lead/tail slivers as well; their silence stays in export.
    for(let i=groups.length-1;i>=0;i--){
      const group=groups[i];
      if(group.candidates.length || group.end-group.start>0.75)continue;
      const next=groups[i+1],previous=groups[i-1];
      if(next?.candidates.length){next.start=group.start;next.members.unshift(...group.members);groups.splice(i,1);}
      else if(previous?.candidates.length){previous.end=group.end;previous.members.push(...group.members);groups.splice(i,1);}
    }
    return groups;
  }
  function candidateSelection(row,id,start=row.start,end=row.end){
    return (row.members || [row]).filter(r=>r.end>start && r.start<end).map(r=>({...selection(r,r.candidates.some(t=>t.id===id)?id:null),start:Math.max(r.start,start),end:Math.min(r.end,end)}));
  }
  function selection(row,takeId){
    const adjustment=row.adjustments?.find(a=>a.takeId===takeId);
    return {start:row.start,end:row.end,takeId,...(adjustment?{adjustment:{...adjustment},adjustmentStart:row.start,adjustmentEnd:row.end}:{})};
  }
  function selections(rows){return rows.map(r=>selection(r,r.enabled?(r.choice==='auto'?r.autoId:r.choice):null));}
  function rangeSelection(rows,duration,start=0,end=duration){
    if(!Number.isFinite(start) || !Number.isFinite(end) || start<0 || end>duration || end<=start || end-start>600)throw Error('请输入有效的起止时间：终点需大于起点，不能超出视频，最长 10 分钟。');
    return selections(rows).filter(row=>row.end>start && row.start<end).map(row=>({...row,start:Math.max(start,row.start),end:Math.min(end,row.end)}));
  }
  function choices(rows){return rows.map(r=>({start:r.start,end:r.end,choice:r.choice,enabled:r.enabled,...(r.adjustments?.length?{adjustments:r.adjustments.map(a=>({...a}))}:{})}));}
  function preview(takes,duration,saved,api=root.EchoAudioExport){return api.selectionPlan(takes,duration,selections(buildRows(takes,duration,saved,api)));}
  function attach({view,doc=root.document,env=root,onRender,onDownload,onChange=()=>{},onClose=()=>{},onStar=null,musicAvailable=null,onPrepareMusic=null}){
    const $=id=>view.getElementById(id),dialog=$('assemblyDialog'),urlApi=env.URL;
    let rows=[],groups=[],takes=[],duration=0,busy=false,revision=0,url=null,editing=null,audition=null,activity='sing';
    // Keep only the current video's two workspaces; recording data stays in storage.
    let workspaceVideoId=null,workspaces={};
    const adjustDialog=$('assemblyAdjustDialog');
    let versionNumbers=new Map();
    const versionTitle=take=>`${take.label || '人声录音'} · 版本 ${versionNumbers.get(take.id)?.number || 1}`;
    const starring=new Set();
    const audio=$('assemblyAudio');
    function element(tag,text,cls){const node=doc.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;}
    const pitchLabel=take=>env.EchoBackingPitch.label(take.backingPitch);
    const time=(seconds,precision=1)=>{const scale=10**precision,rounded=Math.round(seconds*scale)/scale;return `${Math.floor(rounded/60)}:${(rounded%60).toFixed(precision).padStart(precision+3,'0')}`;};
    const title=row=>`${time(row.start,row.precise?3:1)}–${time(row.end,row.precise?3:1)}`;
    function isOpen(){return !!dialog.open;}
    function clearAudio(){audition=null;$('assemblyUseAudition').hidden=true;audio.pause?.();audio.removeAttribute('src');audio.load?.();audio.hidden=true;$('assemblyAudioLabel').textContent='';if(url)urlApi.revokeObjectURL(url);url=null;}
    function exportRange(){
      const custom=$('assemblyScope').value==='custom';
      const start=custom && $('assemblyStart').value!==''?Number($('assemblyStart').value):custom?NaN:0;
      const end=custom && $('assemblyEnd').value!==''?Number($('assemblyEnd').value):custom?NaN:duration;
      const selected=rangeSelection(rows,duration,start,end);
      return {start,end,selected};
    }
    function update(){
      let range,key,error='';try{
        range=exportRange();
        const plan=env.EchoAudioExport.selectionPlan(takes,duration,range.selected);
        key=env.EchoAudioExport.selectedPitch(plan.segments);
      }catch(failure){error=failure.message;}
      const covered=(range?.selected || []).filter(s=>s.takeId).reduce((sum,s)=>sum+s.end-s.start,0);
      $('assemblyCustomRange').hidden=$('assemblyScope').value!=='custom';
      $('assemblyRangeHint').textContent=error || (range?`导出 ${time(range.start)}–${time(range.end)} · ${(range.end-range.start).toFixed(1)} 秒`:'');
      $('assemblyEditorInfo').textContent=`人声覆盖 ${covered.toFixed(1)} / ${(range?range.end-range.start:0).toFixed(1)} 秒 · 未选位置保留空白${key===undefined?'':` · ${env.EchoBackingPitch.label(key)}`}`;
      $('assemblyPreview').textContent=$('assemblyScope').value==='custom'?'▷ 试听选定范围':activity==='sing'?'▷ 试听整首':'▷ 试听整段';
      $('assemblyEditorTimeline').replaceChildren();
      for(const row of rows){
        const inside=range && row.end>range.start && row.start<range.end;
        row.card.hidden=!inside;
        if(inside)row.time.textContent=title({start:Math.max(row.start,range.start),end:Math.min(row.end,range.end),precise:row.precise});
        const id=row.enabled?(row.choice==='auto'?row.autoId:row.choice):null;
        row.check.checked=!!id;row.check.disabled=busy || !row.candidates.length;
        row.card.dataset.selected=String(!!id);
        row.adjust.disabled=busy || !id;
        row.adjust.hidden=!id;
        const local=env.EchoAudioExport.segmentAdjustment(row.adjustments.find(a=>a.takeId===id));
        row.summary.textContent=env.EchoAudioExport.adjusted(local)?summary(local):'';
        row.actions.hidden=!row.summary.textContent;
        row.count.textContent=row.candidates.length?`${row.candidates.length} 个可选片段`:'尚未录制 · 人声留空';
        for(const option of row.options){
          const selected=option.take.id===id;
          option.choose.setAttribute('aria-pressed',String(selected));
          option.choose.disabled=busy;option.play.disabled=busy || !inside;
          option.heading.textContent=`${option.take.starred?'★ ':''}${versionTitle(option.take)}`;
          option.star.textContent=option.take.starred?'★':'☆';
          option.star.setAttribute('aria-pressed',String(!!option.take.starred));
          option.star.setAttribute('aria-label',`${option.take.starred?'取消标星':'标星'} ${option.take.label || '人声录音'}`);
          option.star.disabled=busy || starring.has(option.take.id);
          option.badge.textContent=selected?'已选':'选用';
        }
      }
      for(const group of groups){
        const inside=range && group.end>range.start && group.start<range.end;
        const selectedIds=[...new Set(group.members.filter(r=>r.enabled).map(r=>r.choice==='auto'?r.autoId:r.choice).filter(Boolean))];
        const selected=selectedIds.length>0;
        if(group.card){
          group.card.hidden=!inside;group.card.dataset.selected=String(selected);
          group.check.checked=selected;group.check.indeterminate=selected && group.members.some(r=>!r.enabled);
          group.check.disabled=busy || !group.candidates.length;
          group.count.textContent=`${group.candidates.length} 个可选版本${selectedIds.length>1?' · 已混选':''}`;
          group.adjust.disabled=busy || !selected;group.adjust.textContent=selectedIds.length===1?'微调整段录音':'分段微调';
          for(const option of group.options){
            const covered=group.members.filter(r=>r.candidates.some(t=>t.id===option.take.id));
            const chosen=covered.length && covered.every(r=>r.enabled && (r.choice==='auto'?r.autoId:r.choice)===option.take.id) && group.members.every(r=>covered.includes(r) || !r.enabled);
            option.choose.disabled=busy;option.play.disabled=busy || !inside;
            option.choose.setAttribute('aria-pressed',String(!!chosen));option.badge.textContent=chosen?'已选':'选用';
            option.heading.textContent=`${option.take.starred?'★ ':''}${versionTitle(option.take)}`;
            option.star.textContent=option.take.starred?'★':'☆';option.star.disabled=busy || starring.has(option.take.id);
            option.star.setAttribute('aria-pressed',String(!!option.take.starred));
            option.star.setAttribute('aria-label',`${option.take.starred?'取消标星':'标星'} ${versionTitle(option.take)}`);
          }
        }
        if(!inside)continue;
        const bar=element('button','');bar.type='button';bar.style.flex=String(Math.min(group.end,range.end)-Math.max(group.start,range.start));bar.className=selected?'selected':'';
        bar.title=`${group.label?group.label+' · ':''}${title({start:Math.max(group.start,range.start),end:Math.min(group.end,range.end)})} · ${selectedIds.length===1?group.candidates.find(t=>t.id===selectedIds[0])?.label || '人声录音':selected?'多个片段':'空白'} · 点击定位`;
        bar.setAttribute('aria-label',`定位到 ${bar.title.replace(' · 点击定位','')}`);
        bar.onclick=()=>{
          const card=group.card || group.members[0].card,list=$('assemblyEditorList'),reduced=env.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
          list.scrollTo({top:Math.max(0,card.offsetTop-8),behavior:reduced?'instant':'smooth'});
          if(!reduced)card.animate?.([{outline:'2px solid #b3eedb',outlineOffset:'3px'},{outline:'2px solid transparent',outlineOffset:'3px'}],{duration:1800});
        };
        $('assemblyEditorTimeline').append(bar);
      }
      for(const id of ['assemblyType','assemblyReset','assemblyScope','assemblyStart','assemblyEnd'])$(id).disabled=busy;
      const needsMusic=!!(range && $('assemblyType').value==='mixed' && musicAvailable && !musicAvailable(range));
      $('assemblyMissingMusic').hidden=!needsMusic;
      $('assemblyPrepareMusic').hidden=!onPrepareMusic;$('assemblyPrepareMusic').disabled=busy || !!error;
      for(const id of ['assemblyPreview','assemblyDownload'])$(id).disabled=busy || covered<=0 || !!error || needsMusic;
      $('assemblyCancelRender').hidden=!busy;
      const auditionSelected=audition && (audition.row.members || [audition.row]).every(r=>!r.candidates.some(t=>t.id===audition.id)?!r.enabled:r.enabled && (r.choice==='auto'?r.autoId:r.choice)===audition.id);
      $('assemblyUseAudition').hidden=!audition;
      $('assemblyUseAudition').disabled=busy || !!auditionSelected;
      $('assemblyUseAudition').textContent=auditionSelected?'已选用':'选用试听版本';
      dialog.setAttribute('aria-busy',String(busy));
      for(const id of ['assemblyLocalScope','assemblyLocalDelay','assemblyLocalVolume','assemblyLocalVolumeSlider','assemblyLocalQuieter','assemblyLocalLouder','assemblyLocalFadeIn','assemblyLocalFadeOut','assemblyLocalEarlier','assemblyLocalLater','assemblyLocalReset','assemblyLocalPreview','assemblyLocalContext'])$(id).disabled=busy;
      $('assemblyLocalCancel').hidden=!busy;
    }
    function changed(){revision++;clearAudio();$('assemblyEditorMessage').textContent='选择已更新，请重新试听。';onChange(choices(rows));update();}
    function chooseCandidate(row,id){
      if(busy)return;
      const keepAudio=audition?.row===row && audition.id===id && url;
      for(const part of row.members || [row]){part.enabled=part.candidates.some(t=>t.id===id);if(part.enabled)part.choice=id;}
      if(!keepAudio){changed();return;}
      revision++;onChange(choices(rows));update();
      $('assemblyEditorMessage').textContent='已选用试听版本；当前试听继续播放，完整拼接与导出将使用此选择。';
    }
    $('assemblyUseAudition').onclick=()=>{if(audition)chooseCandidate(audition.row,audition.id);};
    async function toggleStar(take){
      if(busy || !onStar || starring.has(take.id))return;
      const current=takes,value=!take.starred;starring.add(take.id);update();
      try{
        await onStar(take.id,value);
        if(current!==takes || !isOpen())return;
        for(const candidate of takes)if(candidate.id===take.id)candidate.starred=value;
      }catch(error){if(current===takes && isOpen())$('assemblyEditorMessage').textContent=error.message || '星标保存失败，请重试。';}
      finally{starring.delete(take.id);if(current===takes && isOpen())update();}
    }
    function draw(){
      $('assemblyEditorList').replaceChildren();
      for(const group of groups)for(const row of group.members)row.precise=group.members.length>1;
      const atomicCards=new Map();
      for(const row of rows){
        const card=element('article',undefined,'assembly-row'),head=element('div',undefined,'assembly-row-head');
        row.card=card;const label=element('label',undefined,'check');row.check=element('input');row.check.type='checkbox';row.check.setAttribute('aria-label',`导出 ${title(row)} 的人声`);
        row.time=element('span',title(row));label.append(row.check,row.time);row.count=element('small');head.append(label,row.count);
        const candidates=element('div',undefined,'assembly-candidates');candidates.setAttribute('role','group');candidates.setAttribute('aria-label',`${title(row)} 的可选录音`);
        row.options=[];
        for(const take of row.candidates){
          const item=element('div',undefined,'assembly-candidate'),choose=element('button',undefined,'assembly-choice');
          choose.setAttribute('aria-pressed','false');
          const heading=element('span',`${take.starred?'★ ':''}${versionTitle(take)}`,'assembly-choice-title'),badge=element('span','','assembly-choice-badge');
          const detail=element('span',`原片段 ${title(take)} · ${pitchLabel(take)} · ${new Date(take.createdAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'})}${versionNumbers.get(take.id)?.latest?' · 最新':''}`,'assembly-choice-meta');
          choose.append(heading,detail,badge);
          const play=element('button','▷ 试听','compact');play.setAttribute('aria-label',`试听 ${versionTitle(take)} 在 ${title(row)} 的部分`);
          choose.onclick=()=>chooseCandidate(row,take.id);
          play.onclick=()=>render('preview',row,take.id);
          const star=element('button','☆','compact assembly-star');star.hidden=!onStar;
          star.onclick=()=>toggleStar(take);
          item.append(choose,play,star);candidates.append(item);row.options.push({take,choose,play,badge,heading,star});
        }
        const actions=element('div',undefined,'assembly-row-actions');row.actions=actions;row.summary=element('small');row.adjust=element('button','微调此段','assembly-adjust-button');
        row.adjust.title='微调当前区间，或统一调整此录音的所有已选区间';row.adjust.setAttribute('aria-haspopup','dialog');
        row.adjust.onclick=()=>openAdjustment(row);head.append(row.adjust);actions.append(row.summary);
        card.append(head,candidates,actions);atomicCards.set(row,card);
        row.check.onchange=()=>{if(busy)return;row.enabled=row.check.checked;if(row.enabled && row.choice==='auto' && !row.autoId)row.choice=row.candidates[0]?.id || 'auto';changed();};
      }
      for(const group of groups){
        if(group.members.length===1){$('assemblyEditorList').append(atomicCards.get(group.members[0]));continue;}
        const card=element('article',undefined,'assembly-row assembly-group'),head=element('div',undefined,'assembly-row-head');
        group.card=card;const label=element('label',undefined,'check');group.check=element('input');group.check.type='checkbox';
        group.check.setAttribute('aria-label',`导出 ${group.label || title(group)} 的人声`);
        label.append(group.check,element('span',`${group.label?group.label+' · ':''}${title(group)}`));group.count=element('small');head.append(label,group.count);
        const candidates=element('div',undefined,'assembly-candidates');group.options=[];
        for(const take of group.candidates){
          const item=element('div',undefined,'assembly-candidate'),choose=element('button',undefined,'assembly-choice');
          const heading=element('span','','assembly-choice-title'),badge=element('span','','assembly-choice-badge');
          const coverage=group.members.filter(r=>r.candidates.some(t=>t.id===take.id)).reduce((sum,r)=>sum+r.end-r.start,0);
          choose.append(heading,element('span',`原片段 ${title(take)} · ${pitchLabel(take)}${coverage<group.end-group.start-0.001?` · 覆盖 ${coverage.toFixed(1)} 秒，其余人声留空`:''}`,'assembly-choice-meta'),badge);
          choose.onclick=()=>chooseCandidate(group,take.id);
          const play=element('button','▷ 试听','compact');play.setAttribute('aria-label',`试听 ${versionTitle(take)} 在 ${title(group)} 的部分`);play.onclick=()=>render('preview',group,take.id);
          const star=element('button','☆','compact assembly-star');star.hidden=!onStar;star.setAttribute('aria-label',`标星 ${versionTitle(take)}`);star.onclick=()=>toggleStar(take);
          item.append(choose,play,star);candidates.append(item);group.options.push({take,choose,play,heading,badge,star});
        }
        const details=element('details',undefined,'assembly-precise');
        details.append(element('summary','精确选段与微调'),element('p','保留真实录音边界。可单独选用交叠部分、调整音量与对齐；展开前的选择也完整保留。','hint'));
        for(const row of group.members)details.append(atomicCards.get(row));
        group.check.onchange=()=>{if(busy)return;for(const row of group.members){row.enabled=group.check.checked && !!row.candidates.length;if(row.enabled && !row.autoId && row.choice==='auto')row.choice=row.candidates[0].id;}changed();};
        group.adjust=element('button','微调整段录音','assembly-adjust-button');group.adjust.setAttribute('aria-haspopup','dialog');
        group.adjust.onclick=()=>{
          if(busy)return;
          const selected=group.members.filter(r=>r.enabled && (r.choice==='auto'?r.autoId:r.choice));
          const ids=[...new Set(selected.map(r=>r.choice==='auto'?r.autoId:r.choice))];
          if(ids.length===1){openAdjustment(selected[0]);$('assemblyLocalScope').value='take';adjustmentFields();update();$('assemblyEditorMessage').textContent='正在统一微调此录音的所有已选区间；其他录音版本保持不变。';}
          else{details.open=true;selected[0]?.adjust.focus();}
        };
        head.append(group.adjust);card.append(head,candidates,details);$('assemblyEditorList').append(card);
      }
      update();
    }
    async function render(action,row=null,auditionId=null,context=false,sourceId=null){
      if(busy || !isOpen())return;
      let range;try{range=exportRange();}catch(error){$('assemblyEditorMessage').textContent=error.message;update();return;}
      const sourceRows=sourceId?rows.filter(r=>r.enabled && (r.choice==='auto'?r.autoId:r.choice)===sourceId && r.end>range.start && r.start<range.end):null;
      if(sourceRows && !sourceRows.length)return;
      const bounds=sourceRows?{start:sourceRows[0].start,end:sourceRows.at(-1).end}:row;
      const origin=bounds?Math.max(bounds.start-(context?2:0),range.start):range.start,end=bounds?Math.min(bounds.end+(context?2:0),range.end):range.end;
      if(end<=origin)return;
      const selected=auditionId?candidateSelection(row,auditionId,origin,end):rangeSelection(context?rows:sourceRows || (row?[row]:rows),duration,origin,end),length=end-origin;
      try{env.EchoAudioExport.selectedPitch(env.EchoAudioExport.selectionPlan(takes,duration,selected).segments);}
      catch(error){$('assemblyEditorMessage').textContent=error.message;return;}
      if(!selected.some(part=>part.takeId)){$('assemblyEditorMessage').textContent='此范围内没有选中的人声，请先选择录音片段。';return;}
      const token=++revision;busy=true;clearAudio();update();
      const auditionTake=auditionId?row.candidates.find(take=>take.id===auditionId):null;
      const label=sourceId && !context?`此录音的已选部分 ${title({start:origin,end})}`:context?`段落衔接 ${title({start:origin,end})}`:auditionTake?`${title({start:origin,end})} · ${versionTitle(auditionTake)} · ${pitchLabel(auditionTake)}`:origin===0 && end===duration?(activity==='sing'?'整首拼接':'整段配音'):`片段 ${time(origin)}–${time(end)}`;$('assemblyEditorMessage').textContent=`正在本机准备${label}…`;
      const active=()=>isOpen() && token===revision;
      try{
        const result=await onRender({selection:selected,origin,duration:length,withMusic:$('assemblyType').value==='mixed',active});
        if(!active())return;
        if(action==='download'){onDownload(result.blob,{origin,duration:length,partial:origin!==0 || end!==duration});$('assemblyEditorMessage').textContent='已按当前选择开始下载。';}
        else{
          audition=auditionTake?{row,id:auditionId}:null;
          url=urlApi.createObjectURL(result.blob);audio.src=url;audio.hidden=false;audio.load?.();$('assemblyAudioLabel').textContent=`试听：${label}`;
          $('assemblyEditorMessage').textContent=auditionTake?'正在试听此候选片段；点击“选用试听版本”才会修改拼接。':context?'已生成前后衔接试听，可在播放器中拖动进度。':row?'已生成本段试听，可在播放器中拖动进度。':'已生成完整拼接，可在播放器中拖动进度。';
          if(sourceId && !context)$('assemblyEditorMessage').textContent='已生成此录音所有已选部分的试听；未选用此录音的位置保留人声空白。';
          try{await audio.play?.();}catch{if(active())$('assemblyEditorMessage').textContent='试听已准备好，请点击播放器开始播放。';}
        }
      }catch(error){if(active())$('assemblyEditorMessage').textContent=error.message || '拼接失败，请重试。';}
      finally{if(active()){busy=false;update();}}
    }
    function open(options){
      closeAdjustment();activity=options.activity==='speech'?'speech':'sing';takes=options.takes;duration=options.duration;
      versionNumbers=new Map();
      const versionGroups=new Map();
      for(const take of takes){if(!versionGroups.has(take.cueKey))versionGroups.set(take.cueKey,[]);versionGroups.get(take.cueKey).push(take);}
      for(const [key,group] of versionGroups){
        const versions=recordingSelection().versions(group,key);
        versions.forEach((take,index)=>versionNumbers.set(take.id,{number:index+1,latest:index===versions.length-1}));
      }
      rows=buildRows(takes,duration,options.choices,env.EchoAudioExport);
      groups=groupRows(rows,takes,options.cues);
      $('assemblyWholeOption').textContent=activity==='sing'?'整首歌曲':'整段视频';
      $('assemblyMixedOption').textContent=activity==='sing'?'人声＋伴奏':'人声＋背景音';
      const videoId=options.videoId ?? takes[0]?.videoId ?? '';
      if(workspaceVideoId!==videoId){workspaceVideoId=videoId;workspaces={};}
      const workspace=workspaces[activity],sameDuration=workspace?.duration===duration;
      revision++;busy=false;clearAudio();
      $('assemblyScope').value=sameDuration?workspace.scope:'whole';
      $('assemblyStart').value=sameDuration?workspace.start:'0';$('assemblyEnd').value=sameDuration?workspace.end:String(duration);
      $('assemblyStart').max=$('assemblyEnd').max=String(duration);$('assemblyType').value=workspace?.type || (options.withMusic?'mixed':'vocal');
      $('assemblyEditorMessage').textContent='沿时间轴逐段试听候选片段，点击选用；重叠区间默认使用最新录音。选好后可完整试听再导出。';
      const skipped=takes.filter(t=>t.capture==='vocal' && !t.withBacking && t.speed!==1).length;
      if(skipped)$('assemblyEditorMessage').textContent+=` ${skipped} 条非 1× 录音未列入选择。`;
      draw();if(dialog.showModal)dialog.showModal();else dialog.open=true;$('assemblyEditorList').scrollTop=sameDuration?workspace.scrollTop:0;
    }
    $('assemblyPrepareMusic').onclick=()=>{
      if(busy || !onPrepareMusic)return;
      const {start,end}=exportRange();close();onPrepareMusic({start,end});
    };
    function close(){
      if(!isOpen())return;closeAdjustment();
      workspaces[activity]={duration,scope:$('assemblyScope').value,start:$('assemblyStart').value,end:$('assemblyEnd').value,type:$('assemblyType').value,scrollTop:$('assemblyEditorList').scrollTop};
      revision++;busy=false;clearAudio();
      if(dialog.close)dialog.close();else dialog.open=false;
      onClose();$('assembleSong').focus();
    }
    function summary(a){
      const parts=[];
      if(a.delayMs)parts.push(`${a.delayMs<0?'提前':'延后'} ${Math.abs(a.delayMs)} ms`);
      if(a.volume!==1)parts.push(`音量 ${Math.round(a.volume*100)}%`);
      if(a.fadeInSeconds)parts.push(`淡入 ${a.fadeInSeconds}s`);
      if(a.fadeOutSeconds)parts.push(`淡出 ${a.fadeOutSeconds}s`);
      return parts.join(' · ');
    }
    function adjustmentRows(){
      if(!editing)return [];
      if($('assemblyLocalScope').value!=='take')return [editing.row];
      const range=exportRange();
      return rows.filter(row=>row.enabled && (row.choice==='auto'?row.autoId:row.choice)===editing.id && row.end>range.start && row.start<range.end);
    }
    function adjustmentFields(){
      if(!editing)return;
      const {row,id}=editing,source=row.candidates.find(t=>t.id===id),targets=adjustmentRows(),whole=$('assemblyLocalScope').value==='take';
      const read=part=>env.EchoAudioExport.segmentAdjustment(part.adjustments.find(a=>a.takeId===id));
      const a=read(row),first=targets[0],last=targets.at(-1);
      $('assemblyLocalDelay').value=a.delayMs;$('assemblyLocalVolume').value=$('assemblyLocalVolumeSlider').value=Math.round(a.volume*100);
      $('assemblyLocalFadeIn').value=read(first).fadeInSeconds;$('assemblyLocalFadeOut').value=read(last).fadeOutSeconds;
      $('assemblyLocalFadeIn').max=Math.min(3,first.end-first.start);$('assemblyLocalFadeOut').max=Math.min(3,last.end-last.start);
      const inherited=env.EchoVocalEffects.normalize(source.effects).delayMs;
      $('assemblyLocalVolumeLabel').textContent=whole?'已选部分人声音量（%）':'本段人声音量（%）';
      $('assemblyLocalDelayLabel').textContent=whole?'已选部分额外偏移（毫秒）':'本段额外偏移（毫秒）';
      $('assemblyLocalVolumeSlider').setAttribute('aria-label',whole?'已选部分人声音量滑块':'本段人声音量滑块');
      $('assemblyLocalInfo').textContent=`${versionTitle(source)} · 原片段 ${title(source)} · ${whole?`已选 ${targets.length} 个区间`:title(row)}`;
      const mixed=whole && targets.some(part=>read(part).delayMs!==a.delayMs || read(part).volume!==a.volume);
      $('assemblyLocalScopeHint').textContent=whole?`仅修改当前导出范围内选用此录音版本的 ${targets.length} 个区间，不修改其他版本。${mixed?'各区间数值不同，当前显示所点区间的值；只统一你改动的项目。':'只统一你改动的项目。'}`:'只修改当前区间的当前版本；切换候选后分别保留微调。';
      $('assemblyLocalInherited').textContent=`版本对齐 ${inherited} ms ＋ ${whole?'所点区间':'本段'} ${a.delayMs} ms ＝ ${inherited+a.delayMs} ms（负数提前，正数延后）`;
      $('assemblyLocalFadeHint').textContent=whole?'淡入只用于首个已选区间，淡出只用于最后一个；修改某项时清除中间区间的同项淡化，避免重复淡入淡出。最长不超过对应边界区间。':'仅影响此段人声，以该区间边界为准，最长不超过本段。混响仍使用本视频的全局设置。';
      $('assemblyLocalPreview').textContent=whole?'▷ 试听此录音的已选部分':'▷ 试听本段';
      $('assemblyLocalReset').textContent=whole?'重置此录音所有已选区间的微调':'重置本段微调';
    }
    function openAdjustment(row){
      if(busy)return;const id=row.enabled?(row.choice==='auto'?row.autoId:row.choice):null;if(!id)return;
      editing={row,id};$('assemblyLocalScope').value='interval';revision++;clearAudio();
      $('assemblyLocalPlayer').append($('assemblyPlayer'));adjustmentFields();
      $('assemblyEditorMessage').textContent='只调整此区间的当前版本；原始版本和其他区间保持不变。';
      if(adjustDialog.showModal)adjustDialog.showModal();else adjustDialog.open=true;
    }
    function closeAdjustment(){
      if(!editing)return;
      const row=editing.row;editing=null;revision++;busy=false;clearAudio();
      $('assemblyPlayerHome').append($('assemblyPlayer'));
      if(adjustDialog.close)adjustDialog.close();else adjustDialog.open=false;
      update();row.adjust?.focus();
    }
    function saveAdjustment(field){
      if(!editing || busy)return;
      const ids=['assemblyLocalDelay','assemblyLocalVolume','assemblyLocalFadeIn','assemblyLocalFadeOut'];
      if(ids.some(id=>$(id).value==='' || !Number.isFinite(Number($(id).value)))){$('assemblyEditorMessage').textContent='请输入有效的微调数值。';return;}
      const a=env.EchoAudioExport.segmentAdjustment({delayMs:Number($('assemblyLocalDelay').value),volume:Number($('assemblyLocalVolume').value)/100,fadeInSeconds:Number($('assemblyLocalFadeIn').value),fadeOutSeconds:Number($('assemblyLocalFadeOut').value)});
      const {id}=editing,targets=adjustmentRows(),whole=$('assemblyLocalScope').value==='take';
      const fields={assemblyLocalDelay:'delayMs',assemblyLocalVolume:'volume',assemblyLocalFadeIn:'fadeInSeconds',assemblyLocalFadeOut:'fadeOutSeconds'};
      for(const row of targets){
        const previous=env.EchoAudioExport.segmentAdjustment(row.adjustments.find(a=>a.takeId===id));
        const next=whole?{...previous,[fields[field]]:a[fields[field]]}:{...a};
        if(!whole || field==='assemblyLocalFadeIn')next.fadeInSeconds=Math.min(a.fadeInSeconds,whole && row!==targets[0]?0:row.end-row.start);
        if(!whole || field==='assemblyLocalFadeOut')next.fadeOutSeconds=Math.min(a.fadeOutSeconds,whole && row!==targets.at(-1)?0:row.end-row.start);
        row.adjustments=row.adjustments.filter(a=>a.takeId!==id);
        if(env.EchoAudioExport.adjusted(next))row.adjustments.push({takeId:id,...next});
      }
      changed();adjustmentFields();$('assemblyEditorMessage').textContent=`${whole?`此录音的 ${targets.length} 个已选区间`:'本段'}微调已保存，请重新试听确认；完整试听与导出使用相同设置。`;
    }
    $('assemblyLocalScope').onchange=()=>{if(!editing || busy)return;revision++;clearAudio();adjustmentFields();update();$('assemblyEditorMessage').textContent='调整范围已切换，只同步接下来改动的项目。';};
    for(const id of ['assemblyLocalDelay','assemblyLocalVolume','assemblyLocalFadeIn','assemblyLocalFadeOut'])$(id).onchange=()=>saveAdjustment(id);
    $('assemblyLocalVolumeSlider').oninput=()=>{if(!editing || busy)return;$('assemblyLocalVolume').value=$('assemblyLocalVolumeSlider').value;};
    $('assemblyLocalVolumeSlider').onchange=()=>{if(!editing || busy)return;$('assemblyLocalVolume').value=$('assemblyLocalVolumeSlider').value;saveAdjustment('assemblyLocalVolume');};
    for(const [id,step] of [['assemblyLocalQuieter',-1],['assemblyLocalLouder',1]])$(id).onclick=()=>{if(!editing || busy)return;$('assemblyLocalVolume').value=Number($('assemblyLocalVolume').value)+step;saveAdjustment('assemblyLocalVolume');};
    for(const [id,step] of [['assemblyLocalEarlier',-10],['assemblyLocalLater',10]])$(id).onclick=()=>{if(busy || !editing)return;$('assemblyLocalDelay').value=Number($('assemblyLocalDelay').value)+step;saveAdjustment('assemblyLocalDelay');};
    $('assemblyLocalReset').onclick=()=>{if(!editing || busy)return;for(const row of adjustmentRows())row.adjustments=row.adjustments.filter(a=>a.takeId!==editing.id);changed();adjustmentFields();};
    $('assemblyLocalPreview').onclick=()=>editing && render('preview',editing.row,null,false,$('assemblyLocalScope').value==='take'?editing.id:null);
    $('assemblyLocalContext').onclick=()=>editing && render('preview',editing.row,null,true,$('assemblyLocalScope').value==='take'?editing.id:null);
    $('closeAssemblyAdjust').onclick=closeAdjustment;
    adjustDialog.oncancel=event=>{event.preventDefault();closeAdjustment();};
    $('assemblyLocalCancel').onclick=()=>$('assemblyCancelRender').onclick();
    $('closeAssembly').onclick=close;
    dialog.oncancel=event=>{event.preventDefault();close();};
    $('assemblyPreview').onclick=()=>render('preview');$('assemblyDownload').onclick=()=>render('download');
    $('assemblyType').onchange=changed;
    for(const id of ['assemblyScope','assemblyStart','assemblyEnd'])$(id).onchange=()=>{
      if(busy)return;revision++;clearAudio();$('assemblyEditorMessage').textContent='导出范围已更新，请重新试听。';update();
    };
    $('assemblyReset').onclick=()=>{if(busy)return;for(const row of rows){row.choice=row.autoId?'auto':row.candidates[0]?.id || 'auto';row.enabled=!!row.autoId;}changed();$('assemblyEditorMessage').textContent='已恢复自动选择最新版本。';};
    $('assemblyCancelRender').onclick=()=>{revision++;busy=false;clearAudio();update();$('assemblyEditorMessage').textContent='已取消生成，选择仍保留。';};
    return {open,close,isOpen,escape(){if(editing)closeAdjustment();else close();}};
  }
  const api={buildRows,groupRows,candidateSelection,selections,rangeSelection,choices,preview,attach};
  if(typeof module!=='undefined')module.exports=api;else root.EchoAssembly=api;
})(globalThis);
