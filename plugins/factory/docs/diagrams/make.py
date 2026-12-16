#!/usr/bin/env python3
"""Writes the factory's Excalidraw diagrams (*.excalidraw) into this folder.

Edit the layouts below, run `python3 make.py`, then `node render.mjs` to refresh
the SVGs the README shows. Or open any .excalidraw file on excalidraw.com, edit
it there, and export it yourself.
"""
import json
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent
FONT = 5  # Excalifont, the hand-drawn one

C = {
    'step': ('#f8f9fa', '#495057'),
    'agent': ('#e5dbff', '#7048e8'),
    'script': ('#d3f9d8', '#2f9e44'),
    'github': ('#e7f5ff', '#1971c2'),
    'human': ('#fff3bf', '#e67700'),
    'rest': ('#ffe3e3', '#c92a2a'),
    'cloud': ('#c5f6fa', '#0c8599'),
    'local': ('#ffe8cc', '#d9480f'),
    'zone': ('#ffffff', '#adb5bd'),
    'cheap': ('#d3f9d8', '#2f9e44'),
    'mid': ('#d0ebff', '#1971c2'),
    'strong': ('#e5dbff', '#7048e8'),
}


class Diagram:
    def __init__(self):
        self.els = []
        self.by_id = {}
        self.n = 0

    def _base(self, id, type, x, y, w, h, **kw):
        self.n += 1
        e = {
            'id': id, 'type': type, 'x': x, 'y': y, 'width': w, 'height': h,
            'angle': 0, 'strokeColor': '#1e1e1e', 'backgroundColor': 'transparent',
            'fillStyle': 'solid', 'strokeWidth': 2, 'strokeStyle': 'solid',
            'roughness': 1, 'opacity': 100, 'groupIds': [], 'frameId': None,
            'roundness': None, 'seed': random.Random(id).randint(1, 2**31),
            'version': 1, 'versionNonce': random.Random(id + 'v').randint(1, 2**31),
            'isDeleted': False, 'boundElements': [], 'updated': 1, 'link': None,
            'locked': False, 'index': f'a{self.n:04d}',
        }
        e.update(kw)
        assert id not in self.by_id, id
        self.by_id[id] = e
        self.els.append(e)
        return e

    def text(self, id, x, y, text, size=18, color='#1e1e1e', align='left', w=None, container=None):
        lines = text.split('\n')
        width = w or max(len(l) for l in lines) * size * 0.55
        height = len(lines) * size * 1.25
        return self._base(id, 'text', x, y, width, height, strokeColor=color, text=text,
                          originalText=text, fontSize=size, fontFamily=FONT, textAlign=align,
                          verticalAlign='middle' if container else 'top', containerId=container,
                          lineHeight=1.25, autoResize=True)

    def box(self, id, x, y, w, h, text, kind='step', size=18, dashed=False):
        bg, stroke = C[kind]
        r = self._base(id, 'rectangle', x, y, w, h, backgroundColor=bg, strokeColor=stroke,
                       roundness={'type': 3}, strokeStyle='dashed' if dashed else 'solid')
        t = self.text(id + '-t', x + 8, 0, text, size=size, align='center', w=w - 16, container=id)
        t['y'] = y + (h - t['height']) / 2
        r['boundElements'].append({'type': 'text', 'id': t['id']})
        return r

    def zone(self, id, x, y, w, h, title, kind='zone'):
        bg, stroke = C[kind]
        self._base(id, 'rectangle', x, y, w, h, backgroundColor=bg, strokeColor=stroke,
                   strokeStyle='dashed', roundness={'type': 3}, strokeWidth=1)
        self.text(id + '-title', x + 16, y + 10, title, size=20, color=stroke)

    def arrow(self, id, src, dst, pts, label=None, dashed=False, color='#495057', label_at=None):
        x0, y0 = pts[0]
        rel = [[px - x0, py - y0] for px, py in pts]
        xs = [p[0] for p in rel]
        ys = [p[1] for p in rel]
        a = self._base(id, 'arrow', x0, y0, max(xs) - min(xs), max(ys) - min(ys), points=rel,
                       strokeColor=color, roughness=0, elbowed=len(pts) > 2,
                       strokeStyle='dashed' if dashed else 'solid',
                       startArrowhead=None, endArrowhead='arrow', lastCommittedPoint=None,
                       startBinding={'elementId': src, 'focus': 0, 'gap': 6} if src else None,
                       endBinding={'elementId': dst, 'focus': 0, 'gap': 6} if dst else None)
        for s in (src, dst):
            if s:
                self.by_id[s]['boundElements'].append({'type': 'arrow', 'id': id})
        if label:
            w = max(len(l) for l in label.split('\n')) * 15 * 0.55
            lx, ly = label_at or ((pts[0][0] + pts[-1][0]) / 2 - w / 2, (pts[0][1] + pts[-1][1]) / 2 - 26)
            self.text(id + '-l', lx, ly, label, size=15, color=color)
        return a

    def save(self, name):
        doc = {'type': 'excalidraw', 'version': 2, 'source': 'https://excalidraw.com',
               'elements': self.els,
               'appState': {'viewBackgroundColor': '#ffffff', 'gridSize': None}, 'files': {}}
        self.validate()
        (HERE / f'{name}.excalidraw').write_text(json.dumps(doc, indent=1) + '\n')
        print(f'{name}.excalidraw: {len(self.els)} elements')

    def validate(self):
        ids = set(self.by_id)
        for e in self.els:
            assert 'label' not in e and e['type'] != 'diamond', e['id']
            for b in e['boundElements']:
                assert b['id'] in ids, (e['id'], b['id'])
            if e.get('containerId'):
                assert e['containerId'] in ids, e['id']
            for k in ('startBinding', 'endBinding'):
                if e.get(k):
                    assert e[k]['elementId'] in ids, (e['id'], k)
            assert e['x'] >= 0 and e['y'] >= 0, e['id']


# Centre points of a box's edges.
def R(b): return (b['x'] + b['width'], b['y'] + b['height'] / 2)
def L(b): return (b['x'], b['y'] + b['height'] / 2)
def T(b): return (b['x'] + b['width'] / 2, b['y'])
def B(b): return (b['x'] + b['width'] / 2, b['y'] + b['height'])


def loop():
    d = Diagram()
    d.text('title', 40, 30, 'factory: one GitHub issue -> one reviewed pull request', size=30)
    d.text('sub', 40, 76, 'Same loop in the cloud (scheduled) or on your machine (/factory run). You always merge.', size=18, color='#495057')
    W, H = 200, 96
    y1, y2, y3 = 200, 420, 640
    trig = d.box('trigger', 40, y1, W, H, 'Start\ncloud schedule,\nRun now, or\n/factory run', 'cloud', size=16)
    pick = d.box('pick', 300, y1, W, H, '1  Pick issue\noldest `factory` label\n(resume first)', 'script', size=16)
    intake = d.box('intake', 560, y1, W, H, '2  Intake\naccept / ask / reject\nrates risk', 'agent', size=16)
    plan = d.box('plan', 820, y1, W, H, '3  Check plan\neach criterion +\nhow to prove it', 'agent', size=16)
    build = d.box('build', 1080, y1, W, H, '4  Build\ntest first on\nclaude/factory-<n>', 'agent', size=16)
    gate = d.box('gate', 1080, y2, W, H, "5  Gate\nrepo's own checks\n(script)", 'script', size=16)
    verify = d.box('verify', 820, y2, W, H, '6  Verifier\nfresh eyes,\nre-runs everything', 'agent', size=16)
    pr = d.box('pr', 560, y2, W, H, '7  PR + reviews\nCloses #n, proof;\ncode / security / ui', 'agent', size=16)
    ready = d.box('ready', 300, y2, W, H, '8  Ready for you\nre-gated on latest\nmain first', 'human', size=16)
    merge = d.box('merge', 300, y3, W, H, '9  You merge\nissue closes,\ncard -> Done', 'human', size=16)
    ask = d.box('ask', 560, 40 + 80, W, 56, 'asks the author', 'rest', size=15, dashed=True)
    ask['y'] = 116
    d.by_id['ask-t']['y'] = 116 + (56 - d.by_id['ask-t']['height']) / 2
    human = d.box('human', 1080, y3, W, H, 'Needs you\nafter 3 rounds,\nor blocked', 'rest', size=16, dashed=True)

    d.arrow('a-trig', 'trigger', 'pick', [R(trig), L(pick)])
    d.arrow('a-pick', 'pick', 'intake', [R(pick), L(intake)])
    d.arrow('a-intake', 'intake', 'plan', [R(intake), L(plan)])
    d.arrow('a-plan', 'plan', 'build', [R(plan), L(build)])
    d.arrow('a-build', 'build', 'gate', [B(build), T(gate)])
    d.arrow('a-gate', 'gate', 'verify', [L(gate), R(verify)], label='pass')
    d.arrow('a-verify', 'verify', 'pr', [L(verify), R(pr)], label='pass')
    d.arrow('a-pr', 'pr', 'ready', [L(pr), R(ready)], label='all pass')
    d.arrow('a-ready', 'ready', 'merge', [B(ready), T(merge)])
    d.arrow('a-ask', 'intake', 'ask', [T(intake), B(ask)], dashed=True, color='#c92a2a')
    gx, gy = R(gate)
    bx, by = R(build)
    d.arrow('a-fix', 'gate', 'build', [(gx, gy), (gx + 70, gy), (bx + 70, by), (bx, by)], dashed=True,
            color='#c92a2a', label='fail: builder fixes\nthe cause (max 3 rounds)', label_at=(gx + 80, (gy + by) / 2 - 20))
    d.arrow('a-human', 'gate', 'human', [B(gate), T(human)], dashed=True, color='#c92a2a', label='round 3 still red')
    d.text('loopnote', 560, 540, 'A failing verifier or a review asking for\nchanges loops back to Build the same way.', size=16, color='#c92a2a')
    d.text('legend', 560, 640, 'green = script (cheap, tested)\npurple = Claude agent (model picked by risk)\nyellow = you        red dashed = parked', size=16, color='#495057')
    d.text('never', 820, 760, 'Never: merge, push to main, deploy, add secrets or paid services.', size=16, color='#c92a2a')
    d.save('factory-loop')


def architecture():
    d = Diagram()
    d.text('title', 40, 30, 'factory: what runs where', size=30)
    d.zone('z-start', 40, 110, 280, 470, 'How a run starts')
    cloud = d.box('cloud', 70, 170, 220, 100, 'Scheduled cloud task\nClaude Code on the web\nruns /factory run', 'cloud', size=16)
    now = d.box('now', 70, 300, 220, 90, 'Run now\n(from the app or phone)', 'cloud', size=16)
    local = d.box('local', 70, 420, 220, 100, 'Your computer\nClaude Code CLI\n/factory run 12', 'local', size=16)

    d.zone('z-plugin', 380, 110, 420, 470, 'factory plugin (toolbelt)')
    skill = d.box('skill', 420, 170, 340, 80, 'skill: /factory\nthe orchestrator', 'agent', size=17)
    agents = d.box('agents', 420, 280, 340, 110, 'agents: intake, planner, builder,\nverifier, reviewer (code / security / ui)\nmodel per step by risk', 'agent', size=15)
    hook = d.box('hook', 420, 420, 160, 120, 'hook\nchecks when the\nbuilder stops', 'script', size=15)
    spine = d.box('spine', 600, 420, 160, 120, 'bin/factory.mjs\nstate machine:\nnext, move,\nroute, gate', 'script', size=15)

    d.zone('z-gh', 860, 110, 400, 590, 'GitHub (the whole state)')
    issues = d.box('issues', 900, 170, 320, 80, 'Issues + labels\nfactory, building, ready, needs-human', 'github', size=15)
    branch = d.box('branch', 900, 280, 320, 70, 'Branch claude/factory-<n>\ncode + tests', 'github', size=15)
    pr = d.box('pr', 900, 380, 320, 80, 'Pull request "Closes #n"\ncheck plan + real output', 'github', size=15)
    actions = d.box('actions', 900, 490, 320, 70, 'Actions: CI + Claude review', 'github', size=15)
    board = d.box('board', 900, 590, 320, 80, 'Projects board\nTodo / Building / Needs you / Done', 'github', size=15)

    you = d.box('you', 420, 620, 340, 80, 'You: read the proof, merge', 'human', size=18)

    for src, box in (('cloud', cloud), ('now', now), ('local', local)):
        sx, sy = R(box)
        tx, ty = L(skill)
        d.arrow(f'a-{src}', src, 'skill', [(sx, sy), (350, sy), (350, ty), (tx, ty)])
    d.arrow('a-skill-agents', 'skill', 'agents', [B(skill), T(agents)])
    sx, sy = B(agents)
    d.arrow('a-agents-spine', 'agents', 'spine', [(680, sy), (680, 420)])
    d.arrow('a-spine-issues', 'spine', 'issues', [(760, 480), (830, 480), (830, 210), (900, 210)], label='labels +\nstate', label_at=(770, 490))
    d.arrow('a-agents-branch', 'agents', 'branch', [R(agents)[0:1] + (315,), (900, 315)], label='commits')
    d.arrow('a-branch-pr', 'branch', 'pr', [B(branch), T(pr)])
    d.arrow('a-pr-actions', 'pr', 'actions', [B(pr), T(actions)])
    d.arrow('a-actions-board', 'actions', 'board', [B(actions), T(board)])
    d.arrow('a-pr-you', 'pr', 'you', [(900, 440), (840, 440), (840, 660), (760, 660)], label='ready', label_at=(770, 610))
    d.text('note', 40, 610, 'Cloud containers are thrown away after\neach run, so nothing important lives\non disk. Cloud and local runs can\npick up each other\'s jobs.', size=15, color='#495057')
    d.save('factory-architecture')


def routing():
    d = Diagram()
    d.text('title', 40, 30, 'factory: cheapest model that does each job', size=30)
    d.text('sub', 40, 76, 'All models share your plan\'s 5-hour window. Smaller ones use less of it.', size=18, color='#495057')
    intake = d.box('intake', 40, 200, 220, 110, 'Intake (Sonnet)\nrates RISK and\nSURFACES', 'agent', size=17)
    route = d.box('route', 320, 200, 200, 110, 'route\n(script)\nfactory.json', 'script', size=17)
    d.arrow('a-ir', 'intake', 'route', [R(intake), L(route)])
    cols = [('low', 'cheap', 'Haiku', 'Sonnet', 'Sonnet'), ('medium', 'mid', 'Sonnet', 'Sonnet', 'Sonnet'), ('high', 'strong', 'Sonnet', 'Opus', 'Opus')]
    x = 600
    for i, (risk, kind, code, builder, verifier) in enumerate(cols):
        y = 130 + i * 150
        b = d.box(f'r-{risk}', x, y, 540, 110, f'{risk} risk\nbuild: {builder}   verify: {verifier}   code review: {code}', kind, size=17)
        rx, ry = R(route)
        d.arrow(f'a-r-{risk}', 'route', f'r-{risk}', [(rx, ry), (560, ry), (560, y + 55), (x, y + 55)])
    d.box('ui', 600, 590, 260, 80, '+ ui surface\nUI review: Sonnet', 'github', size=16)
    d.box('sec', 880, 590, 260, 80, '+ security or data\nSecurity review: Opus', 'rest', size=16)
    d.text('note', 40, 380, 'Examples\nlow: copy fix, small UI tweak\nmedium: new screen, several files\nhigh: data, auth, money, native code\n\nOverride in .claude/factory.json:\n{"models": {"builder":\n  {"medium": "opus"}}}', size=16, color='#495057')
    d.save('factory-model-routing')


def states():
    d = Diagram()
    d.text('title', 40, 20, 'factory: the state machine (bin/lib.mjs)', size=30)
    d.text('sub', 520, 110, 'Every move goes through `factory.mjs move`. For the purple and green steps\nthe script reads the verdict from the evidence file itself. Anything not drawn\nhere is refused.', size=16, color='#495057')
    W, H = 200, 96
    ya, yb = 240, 480
    new = d.box('new', 40, ya, 170, H, 'new\nlabel `factory`', 'github', size=16)
    intake = d.box('intake', 260, ya, W, H, 'intake\nevidence: intake.md\nDECISION: ...', 'agent', size=15)
    plan = d.box('plan', 500, ya, W, H, 'plan\nevidence:\ncheck-plan.md', 'agent', size=15)
    build = d.box('build', 740, ya, W, H, 'build (round r)\nevidence: build.md\n+ pushed, clean', 'agent', size=15)
    gate = d.box('gate', 980, ya, W, H, 'gate\nevidence: gate.log\nfor this commit', 'script', size=15)
    verify = d.box('verify', 980, yb, W, H, 'verify\nevidence:\nverify-r.md', 'agent', size=15)
    pr = d.box('pr', 740, yb, W, H, 'pr\nevidence: one open\nPR from the branch', 'github', size=15)
    review = d.box('review', 500, yb, W, H, 'review\nevery lens PASS +\nsynced green gate', 'agent', size=15)
    ready = d.box('ready', 260, yb, W, H, 'ready\nyou merge', 'human', size=16)
    info = d.box('info', 150, 110, 170, 60, 'needs-info', 'rest', size=15, dashed=True)
    rej = d.box('rej', 340, 110, 150, 60, 'rejected', 'rest', size=15, dashed=True)
    retry = d.box('retry', 740, 372, 200, 76, 'retry\nround < 3: build r+1\nround 3: needs-human', 'rest', size=14, dashed=True)
    human = d.box('human', 1220, yb, 170, H, 'needs-human\nrework or reject', 'rest', size=15, dashed=True)
    d.arrow('s1', 'new', 'intake', [R(new), L(intake)], label='start')
    d.arrow('s2', 'intake', 'plan', [R(intake), L(plan)], label='accept')
    d.arrow('s3', 'plan', 'build', [R(plan), L(build)], label='done')
    d.arrow('s4', 'build', 'gate', [R(build), L(gate)], label='done')
    d.arrow('s5', 'gate', 'verify', [B(gate), T(verify)], label='pass', label_at=(1090, 410))
    d.arrow('s6', 'verify', 'pr', [L(verify), R(pr)], label='pass')
    d.arrow('s7', 'pr', 'review', [L(pr), R(review)], label='done')
    d.arrow('s8', 'review', 'ready', [L(review), R(ready)], label='pass')
    d.arrow('s9', 'intake', 'info', [(300, ya), (300, 200), (235, 200), (235, 170)], dashed=True, color='#c92a2a', label='ask', label_at=(250, 205))
    d.arrow('s10', 'intake', 'rej', [(420, ya), (420, 170)], dashed=True, color='#c92a2a', label='reject', label_at=(428, 195))
    d.arrow('s11', 'gate', 'retry', [(1000, ya + H), (1000, 395), (940, 395)], dashed=True, color='#c92a2a', label='fail', label_at=(1004, 345))
    d.arrow('s12', 'verify', 'retry', [(1000, yb), (1000, 425), (940, 425)], dashed=True, color='#c92a2a', label='fail', label_at=(1004, 440))
    d.arrow('s13', 'review', 'retry', [(600, yb), (600, 410), (740, 410)], dashed=True, color='#c92a2a', label='changes', label_at=(610, 370))
    d.arrow('s14', 'retry', 'build', [(840, 372), (840, ya + H)], dashed=True, color='#c92a2a')
    d.arrow('s15', 'ready', 'build', [(300, yb + H), (300, 620), (715, 620), (715, 350), (770, 350), (770, ya + H)], dashed=True, color='#e67700', label='rework (your feedback) -> build round 1', label_at=(445, 625))
    yc = 720
    vapp = d.box('vapp', 300, yc, 230, H + 10, 'verify-app\nproof: run on main contains\nthe merge + shots + video\n+ app-verify.md', 'agent', size=14)
    dev = d.box('dev', 600, yc, 210, H + 10, 'device-check\nonly if the repo asks:\na person comments\nDEVICE CHECK: PASS', 'human', size=14, dashed=True)
    done = d.box('done', 880, yc, 220, H + 10, 'done\nevery stage on record\nproof in the comment\nlabel factory:done', 'script', size=14)
    d.arrow('s16', 'ready', 'vapp', [(400, yb + H), (400, yc)], label='merged (checked on GitHub)', label_at=(410, 668))
    d.arrow('s17', 'vapp', 'dev', [R(vapp), L(dev)], label='pass')
    d.arrow('s18', 'dev', 'done', [R(dev), L(done)], label='pass')
    d.arrow('s19', 'vapp', 'done', [(415, yc + H + 10), (415, yc + H + 50), (990, yc + H + 50), (990, yc + H + 10)], dashed=True, label='pass, no device check needed', label_at=(560, yc + H + 56))
    d.arrow('s20', 'dev', 'human', [(705, yc), (705, yc - 28), (1180, yc - 28), (1180, yb + 48), (1220, yb + 48)], dashed=True, color='#c92a2a', label='fail (app or device) -> needs-human', label_at=(860, yc - 52))
    d.text('n-gate', 1140, yc + 60, 'Done gate: while any other job is\npast new and not done, `next` says\nblocked, `move start` refuses and the\nhook refuses a new factory branch.', size=15, color='#2f9e44')
    d.text('n-human', 1220, 600, 'Also reached when the builder\nwrites STATUS: BLOCKED, or\nround 3 still fails.\nrework -> build round 1\nreject -> rejected', size=15, color='#c92a2a')
    d.text('n-info', 40, yc + 170, 'needs-info: when the author answers,\n`next` returns "answered" and intake runs again.', size=15, color='#495057')
    d.save('factory-states')


def hub():
    d = Diagram()
    d.text('title', 40, 30, 'GitHub as the project hub (what the factory reads)', size=30)
    repo = d.box('repo', 470, 300, 300, 110, 'Your repo\nAGENTS.md = the rulebook\nevery tool reads', 'github', size=17)
    docs = d.box('docs', 60, 130, 330, 120, 'docs/\nPRD, ERD (Mermaid), design,\ndecisions, roadmap, testing', 'step', size=16)
    ms = d.box('ms', 60, 300, 330, 100, 'Milestones\none per phase, with progress', 'step', size=16)
    issues = d.box('issues', 60, 450, 330, 120, 'Issues + sub-issues\ntasks with acceptance-criteria\nchecklists; label `factory`', 'step', size=16)
    board = d.box('board', 850, 130, 330, 120, 'Projects board\nboard, table and roadmap views\ngrouped by phase', 'step', size=16)
    prs = d.box('prs', 850, 300, 330, 100, 'Pull requests\ncheck plan + proof, Closes #n', 'step', size=16)
    ci = d.box('ci', 850, 450, 330, 120, 'Actions\ntests, typecheck, builds,\nClaude review; red shows on board', 'step', size=16)
    fac = d.box('fac', 470, 560, 300, 90, 'factory\nreads all of it, writes PRs', 'agent', size=17)
    for name, b in (('docs', docs), ('ms', ms), ('issues', issues)):
        d.arrow(f'a-{name}', name, 'repo', [R(b), L(repo)] if name == 'ms' else [R(b), (430, R(b)[1]), (430, L(repo)[1]), L(repo)])
    for name, b in (('board', board), ('prs', prs), ('ci', ci)):
        d.arrow(f'a-{name}', 'repo', name, [R(repo), L(b)] if name == 'prs' else [R(repo), (810, R(repo)[1]), (810, L(b)[1]), L(b)])
    d.arrow('a-fac', 'fac', 'repo', [T(fac), B(repo)])
    d.save('project-hub')


STEPS = [
    # step, who (kind), reads, does, writes, script checks
    ('1  Pick', ('script: F next', 'script'),
     'GitHub issues labeled `factory`,\ntheir stage labels and state comments',
     'resume a job in progress first,\nthen an answered question,\nthen the oldest new issue',
     'nothing',
     'skips parked, closed\nissues and PRs'),
    ('2  Intake', ('agent: intake\n(Sonnet)', 'agent'),
     'AGENTS.md / CLAUDE.md, the baselines\nit lists (decisions, PRD, design,\nroadmap), issue.md (quoted data)',
     'accept, ask (max 3 questions)\nor reject; rates RISK and\nSURFACES; narrows scope',
     'intake.md\nroute.json (F route)\nissue comment + label',
     'first line DECISION: ...\nno accept without route.json'),
    ('3  Plan', ('agent: planner\n(Sonnet)', 'agent'),
     'AGENTS.md, baselines, testing doc,\nintake.md, the code it will touch',
     'one row per acceptance criterion:\nbaseline, proof that can fail,\ncommand; manual steps named',
     'check-plan.md',
     'first line PLAN: READY\nor PLAN: BLOCKED'),
    ('4  Build', ('agent: builder-<n>\n(Sonnet, Opus if high)', 'agent'),
     'AGENTS.md, check-plan.md, intake.md;\nround 2+: gate.log, verify-*.md,\nreview-*.md or feedback-*.md',
     'red tests first, then code;\nruns the checks; updates the\ndocs the change made wrong',
     'commits on claude/factory-<n>\nbuild.md\n(+ STATUS / DECISIONS / ROADMAP)',
     'STATUS: READY, clean tree,\nbranch pushed; stop hook\nre-runs checks once'),
    ('5  Gate', ('script: F gate', 'script'),
     '.claude/factory.json from the\nbase branch (checks command,\nprotected paths)',
     'runs the checks command;\nfails on any protected path\nthe branch touched',
     'gate.log\n(commit, exit code, synced)',
     'record must match HEAD'),
    ('6  Verify', ('agent: verifier\n(fresh context)', 'agent'),
     'AGENTS.md, check-plan.md, intake.md,\nthe full diff; build.md only last',
     're-runs every check itself;\nlooks for weakened tests,\nscope creep, docs left wrong',
     'verify-<round>.md',
     'first line VERDICT: PASS\nor VERDICT: FAIL'),
    ('7  PR', ('orchestrator\n(the factory skill)', 'script'),
     'check-plan.md, gate.log,\nverify-<round>.md',
     'opens a draft PR:\nCloses #n, the plan, the real\ngate and verifier output',
     'pull request (proof pack)',
     'exactly one open PR\nfrom the branch'),
    ('8  Review', ('agents: reviewer x lens\ncode / ui / security', 'agent'),
     'AGENTS.md, design rules, intake.md,\ncheck-plan.md, the diff, the GitHub\nreview bot (code lens), last round',
     'one lens each, in parallel;\nonly findings >= 80% sure;\nthen F gate --sync merges main',
     'review-<lens>-<round>.md\ngate.log (synced)',
     'every lens PASS and a\nsynced green gate on HEAD'),
    ('9  Hand-off', ('you', 'human'),
     'the PR, its proof and reviews',
     'merge, or /factory <feedback>\n(back to Build), or reject',
     'feedback-<k>.md (your words)',
     'factory never merges'),
]


def steps():
    d = Diagram()
    d.text('title', 40, 30, 'factory: who runs each step, what it reads, what it writes', size=30)
    d.text('sub', 40, 76, 'Job files live in .factory/<issue>/ (gitignored, rebuilt from GitHub). '
           'State moves only through `F move`, which reads the files itself.', size=18, color='#495057')
    cols = [('Step', 150), ('Who runs it', 220), ('Reads', 330), ('Does', 290), ('Writes', 320), ('Script checks before moving on', 290)]
    x0, y = 40, 130
    x = x0
    for i, (name, w) in enumerate(cols):
        d.box(f'h{i}', x, y, w - 8, 44, name, 'zone', size=17)
        x += w
    y += 56
    RH = 92
    for r, (step, (who, kind), reads, does, writes, checks) in enumerate(STEPS):
        x = x0
        cells = [(step, 'step', 18), (who, kind, 15), (reads, 'zone', 14), (does, 'zone', 14), (writes, 'github', 14), (checks, 'script', 14)]
        for c, ((text, k, size), (_, w)) in enumerate(zip(cells, cols)):
            d.box(f'r{r}c{c}', x, y, w - 8, RH, text, k, size=size)
            x += w
        y += RH + 10
    d.text('loop', 40, y + 10, 'Gate FAIL, verifier FAIL or review CHANGES -> back to 4 Build with the failing file named, round + 1. '
           'After round 3 the job parks at factory:needs-human.', size=16, color='#c92a2a')
    d.text('forge', 40, y + 40, 'forge is not called at runtime. factory is standalone; '
           'if forge is also enabled in the repo, its guard hooks protect factory runs too.', size=16, color='#495057')
    d.save('factory-steps')


if __name__ == '__main__':
    loop()
    architecture()
    routing()
    states()
    hub()
    steps()
