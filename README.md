# photoreal-room-web

Blender（Cycles）で作ったフォトリアルな部屋を、ブラウザで歩き回れるようにした three.js のサイトです。

**サイト**：https://nkondo-ft.github.io/photoreal-room-web/

- PC：ドラッグで見回す・WASD で歩く・C でしゃがむ・Shift でゆっくり
- スマホ：指でなぞって見回す（指と逆向きに視点が動く）・左下のスティックで歩く・右下のボタンでしゃがむ
- 右上のボタンで時間帯（西日・朝・昼・夕方・夜）を切り替え
- スマホでは軽いデータ（画像 512px・点を減らした形）を自動で読み込みます。リンクは PC と同じです

## しくみ（なぜ軽くてきれいなのか）

1. **色・凹凸・つやは、それぞれの物が元々持っている画像をそのまま使う**（部屋全体を画像に焼き直さない）。木目などは1枚の画像をくり返して貼るので、くっきりしたまま
2. **光の当たり方だけを Blender で焼き、形の点（頂点）ごとの数字として持たせる**。明るさに加えて「主な光の向き」も持たせ、凹凸の画像にも陰影が付くようにしている
3. **西日の直射だけはブラウザでその場で計算**（柔らかい影。窓から遠いほどぼける）
4. 映り込みは時間帯ごとの部屋のパノラマ、色の仕上げは Blender の AgX をそのまま LUT で
5. 最初は1つの時間帯の光だけ読み込み、ほかの時間帯は表示されてから裏で読み込む

## フォルダ

| 場所 | 中身 |
|---|---|
| `docs/` | 公開しているサイトそのもの（GitHub Pages はここを配信） |
| `web/` | サイトのソース（`src/main.js` がビューア本体、`index.html`） |
| `web/tools/` | データ作りと確認の道具（下の表） |
| `blender/` | Blender で光を焼いて書き出すスクリプト（`export_bake.py`）、正解の画を描くスクリプト（`render_truth.py`） |

### 手元で動かす

```bash
cd web
npm install
```

`docs/data/` の中身を `web/public/data/` にコピーしてから：

```bash
npm run dev
```

http://127.0.0.1:5320 で開きます。`?mobile` でスマホ用のデータ、`?pc` で PC 用のデータを強制できます。`?hud` で左下に fps などが出ます。

### データの作り方（概要）

1. Blender を画面なしで動かして光を焼く：`blender -b 部屋.blend --python blender/export_bake.py`（元の .blend は保存しない。部屋の .blend はこのリポジトリには入っていません）
2. `web/tools/fixglb.mjs` → `split_states.mjs`（Draco で圧縮、最初の時間帯だけ glb に入れ、残りは `gi_<時間帯>.bin`）
3. スマホ用：`web/tools/mobile.mjs`（`STAGE=tex` → `simp2` → `ktx` を別々に実行）→ `split_states.mjs`
4. KTX2 版（GPU メモリ約半分）：`web/tools/swap_ktx2.mjs`
5. 確認：`cap.mjs`（同じ視点を撮り比べ）、`mobile_test.mjs`（スマホの大きさ・タッチ・メモリ）、`walk_test.mjs`（PC の操作）、`compare.mjs`（読み込み時間・fps・GPU メモリ）

| 道具 | 何をするか |
|---|---|
| `split_states.mjs` | 光を 12bit にして最初の時間帯だけ glb に。残りの時間帯を頂点の順番に合わせて別ファイルに |
| `mobile.mjs` | スマホ用データ（画像の縮小・単純な面だけ点を減らす・KTX2） |
| `swap_ktx2.mjs` | 形はそのままで画像だけ KTX2 に（4の倍数でない画像や、色と凹凸で共有している画像も自動で直す） |
| `strip_assets.mjs` | 指定した材質の物をデータから外す（このリポジトリの公開用に使用） |
| `build_artifact.mjs` | claude.ai の Artifact に載せる形に包む（GitHub Pages では不要） |

## 素材のクレジット

このサイトの 3D モデル・画像の多くは自作、または CC0 です。次の素材は作者名の表示が必要です。

- **"PC wireless mouse"** by CheBe (@che_be) — https://sketchfab.com/3d-models/pc-wireless-mouse-df32a4319f304bc29330bf8c53c4adde — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)（机のマウス）
- **"Film Can"** by 321Blender — https://sketchfab.com/3d-models/film-can-9573a3fce4324a5cae5676b9b7c75a52 — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)（はしご型の棚のフィルム缶）

CC0（自由に使える）：
- [Poly Haven](https://polyhaven.com/)：質感（oak_wood_planks・walnut_veneer_02・smoked_walnut_veneer・white_stucco・poly_wool_herringbone・american_walnut_veneer）、モデル（potted_plant_04・ceramic_vase_03・binder_notebook・stationery_supplies・office_notepads・digital_wrist_watch・postcard_set_01・vintage_video_camera・standing_picture_frame_01・Camera_01・alarm_clock_01・portable_cassette_player・binoculars・industrial_wall_sconce）、HDRI（rooftop_day）
- [ambientCG](https://ambientcg.com/)：外壁（Facade020A ほか）、汚れ（Fingerprints002・Smear004・SurfaceImperfections003・Scratches005）

そのほか：
- 椅子・モニター・マイク・カメラ・小物などは [Tripo](https://www.tripo3d.ai/) で生成したモデル（有料プラン）
- ポスター・写真・背表紙・ジャケット・向かいの建物の外壁などの絵柄は AI で生成した架空のもの（実在の作品・ロゴは使っていません）
- 家具・建具・本・レコード・額などは Blender のスクリプトで自作

**外した素材**：元の部屋にはプリンターの上のつる植物と、ドアの前のスリッパ（どちらも BlenderKit の無料素材）がありましたが、BlenderKit の規約で素材のファイルを誰でもダウンロードできる場所に置けないため、このリポジトリのデータからは外しています（焼いた光は作り直していないので、その場所にうっすら影が残っています）。

## ライセンス

**コード**（`web/` のソースと道具、`blender/` のスクリプト、`docs/` の JavaScript）は [MIT License](LICENSE) です。誰でも自由に使う・直す・配る・商用に使うことができます。ライセンスの文面と作者名を残してください。

**3D モデル・画像などのデータ**（`docs/data/` の中身）は MIT の対象外です。上の「素材のクレジット」のとおり、それぞれの素材のライセンス（CC0、CC BY 4.0 など）に従ってください。
