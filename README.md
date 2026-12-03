# Corpus · 人体实验室

浏览器里的人体软组织与衣物仿真。成年女性人体、乳房与臀腿的软组织、文胸与内裤的布料、长筒袜与连裤袜,全部在本机实时计算和渲染。

页面含裸露的成人人体模型。

在线演示:<https://xuanji86.github.io/corpus-lab/>

![界面](screenshots/readme/ui-desktop.jpg)

![下装与袜类](screenshots/readme/lower-front.jpg)

## 运行

需要 Node 22 以上和一个支持 WebGL 2 的浏览器。没有依赖,不用安装,不用构建。

```bash
node serve.mjs
```

打开 <http://localhost:5178/>。换端口:`node serve.mjs 8080`。

## 能做什么

- 体型:三套体型预设、臀腿调节(臀围、臀部、大腿、小腿、腿长与五种下身预设)、下胸围、罩杯、六种胸型,以及间距、下垂、朝向等细调
- 姿势:S 形站姿(默认,重心在右腿,左脚踮起)、自然站姿,以及分腿、踮脚、交叉腿、模特步;切换时衣物保持原状并重新贴合。站姿在 `tools/body-pose.mjs` 的 STANCES 表里定义,构建时逐体型求解。手臂另成一层,可与任一站姿组合:垂手(默认)、斜上举、上举、单臂举(ARMS 表);也可直接拖手(连带前臂)或拖肘自由摆臂,肩肘在关节上限内跟随、碰到身体即停,手腕随抬臂自动放松,松手后衣物重新贴合;拖出的姿势不进网址、不保存,点预设回到预设(垂手即复位)。抬臂时胸围读数、罩杯与文胸尺码按垂手测量,保持不变。腿同样可以直接拖:拖小腿或脚,脚跟着走、髋膝自动弯;拖膝盖则摆大腿;另一只脚站定,整个人移到支撑脚上方,抬起的大腿碰到垂着的手时手臂自动让开;大腿上段仍是软组织,「牵拉」先作用于袜子
- 逐关节调节:姿势面板按左臂、右臂、左腿、右腿列出各关节每个方向的滑杆(肩、肘、前臂、腕;髋、膝、踝、趾),范围随其他角度联动,摆不出的姿势拉回最近的合法姿势;「摆姿势」工具下点关节,画面上出现该关节各方向的旋转环,拖环即转
- 软组织(乳房,臀部与大腿上段):重力、晃动、按压、整手握持、双指捏合,体积守恒;穿着的内裤与袜类随之变形
- 文胸:多款版型(含哑光的棉质背心),按身体尺码自动配码或手动选码;过小会勒、过大会空;可拉扯、可撕裂
- 下装与袜类:内裤(含棉质款)、吊袜带、长筒袜、连裤袜;丝袜可调厚度(5–80 D,越厚越不透、越难撕、破洞和抽丝越小)、光泽,可选渔网与蕾丝花纹;袜口与内裤腿口勒痕、抽丝、撕裂
- 手势:整手握、双指捏、按压隔着衣物作用到身体;「牵拉」拽衣物,拉扯时身体有反馈;「摆姿势」点选关节
- 近景:皮肤的色彩变化、纹理与高光按部位不同;印花、蕾丝与针织在放大时保持清晰
- 机位:全身、上身、下身、足部,足部有正面、侧面、后跟、脚趾、脚底;下身有膝窝
- 衣物的穿着状态只由显式操作改变:改体型、尺码、臀腿不会把脱下或撕破的衣物恢复
- 声音:织物摩擦、撕裂、回弹(默认静音)

## 检查

```bash
npm run check
```

不需要浏览器:几何、体型、臀腿调节、手部接触、罩杯贴合、尺码、布料、物理、臀腿软组织、各站姿、各手臂姿势(及页面摆手臂与构建摆法一致)、前臂旋转与手腕屈伸的可动范围、肩肘的可动范围、脚本拖动手臂(上限、皮肤拉伸、不穿进身体、松手结果一致)、腿的摆姿(角度读回、脚本拖腿不穿进身体、支撑脚不滑、重心落在支撑脚上、挡路的手臂让开)。

```bash
npm run check:browser
```

需要本机有 Chrome,并且页面服务已在运行。默认连 `http://localhost:5178/`,用 `LAB_URL` 改地址,用 `CHROME_PATH` 指定浏览器。

两组都是多项同时跑,跑完全部再汇总失败项。改动过程中只跑相关的几项,全部项目留到改完再跑:

```bash
npm run check -- stance legs
npm run check:browser -- sway feet
npm run check:browser -- --list
```

```bash
npm run bench
```

核心模块的 CPU 耗时。

固定机位截图,用于改动前后对照:

```bash
node tools/shoot.mjs http://localhost:5178/ .shots/out
```

## 结构

```
index.html, studio.css   页面与样式
serve.mjs                本地静态服务
src/main.js              入口,只负责装配
src/app/                 页面层:舞台、人体与衣物的运行时、镜头、输入、反馈、声音、主循环、面板、调试钩子
src/human.js             人体:变形目标、体型、胸型参数
src/pose.js              关节转动(构建与页面共用一份)、关节上限、手臂骨架在页面里的实时摆姿
src/reach.js             拖动手臂:反解、上限、碰到身体即停;手臂给摆出的腿让位(无 DOM,检查里直接跑)
src/legs.js              腿:骨架、关节上限、拖动反解、支撑脚与重心(无 DOM)
src/surface.js           最近表面点的网格查询(拖臂碰撞与构建共用)
src/subdiv.js            Catmull-Clark 细分
src/soft.js              软组织(乳房与臀腿共用)
src/bra.js, cup-*.js     文胸布料、罩杯贴合与压力
src/legwear.js 等        内裤与袜类
src/skin.js, *-material.js, studio-shadow.js   皮肤与织物材质、阴影
public/                  人体数据、衣物、皮肤、环境光、Three.js
tools/                   构建脚本、检查、原始素材
```

`src/app/` 的依赖方向单向:stage → figure → limbs → rings → view → input → sound → loop → ui → debug → main。

调试时在控制台用 `window.__lab`。

## 重新生成数据

`public/body.json` 和 `public/bodies/` 是生成物,不要手改。改 `tools/build-body.mjs` 或 `tools/makehuman/` 下的原始素材后:

```bash
node tools/build-body.mjs
```

衣物贴图的原图在 `tools/makehuman/clothes/` 各款目录里,页面用的是 `public/garments/` 下的 WebP。改了原图后删掉对应的 `.webp` 再跑上面的命令(需要 `cwebp`)。

棉质套装的贴图从官方素材包重新生成(需要带 WebP 的 Pillow):`python3 tools/build-cotton-textures.py <解压目录>/clothes`。

## 许可

代码以 [AGPL-3.0](LICENSE) 发布。

素材各有来源和许可(MakeHuman、MakeHuman 社区作者、Microsoft Mixed Reality Toolkit、Poly Haven、Three.js),逐项列在 [CREDITS.md](CREDITS.md)。
