"""Generate original, code-drawn tab icons (no downloaded assets)."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1] / 'miniprogram'
icons = ROOT / 'assets'
icons.mkdir(exist_ok=True)
for name in ['home', 'devices', 'trends', 'alerts', 'family']:
    for selected in (False, True):
        image = Image.new('RGBA', (144, 144))
        d = ImageDraw.Draw(image)
        color = '#E0704A' if selected else '#A99389'
        def line(points): d.line(points, fill=color, width=8, joint='curve')
        if name == 'home':
            line([(20,66),(72,22),(124,66)])
            line([(34,60),(34,120),(58,120),(58,86),(86,86),(86,120),(110,120),(110,60)])
        elif name == 'devices':
            for x in (24,82):
                for y in (24,82): d.rounded_rectangle((x,y,x+38,y+38),radius=8,outline=color,width=7)
        elif name == 'trends':
            line([(25,26),(25,118),(122,118)])
            line([(40,94),(65,72),(84,85),(116,39)])
        elif name == 'alerts':
            d.arc((38,27,106,103),180,360,fill=color,width=7)
            line([(38,64),(38,91),(25,107),(119,107),(106,91),(106,64)])
            d.arc((58,102,86,128),0,180,fill=color,width=7)
        else:
            # 两个依偎的人 + 小爱心
            d.ellipse((30,30,66,66),outline=color,width=7)
            d.ellipse((80,40,110,70),outline=color,width=7)
            d.arc((14,74,82,142),180,360,fill=color,width=8)
            d.arc((70,82,126,138),180,360,fill=color,width=8)
            d.polygon([(72,14),(66,8),(60,12),(60,18),(72,28),(84,18),(84,12),(78,8)],fill=color)
        image.resize((72,72),Image.Resampling.LANCZOS).save(icons / (name + ('-on' if selected else '') + '.png'))

titles={'home':'灵犀 · 安心相伴','devices':'家中设备','trends':'环境趋势','alerts':'守护消息','family':'我的家人','settings':'设置与连接','scenes':'生活场景','member':'家人资料'}
import json
for name,title in titles.items():
    (ROOT / 'pages' / name / 'index.json').write_text(json.dumps({'navigationBarTitleText':title},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
