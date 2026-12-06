---
"@webxr-jp/avatar-optimizer": patch
---

アトラス化で両面表示（doubleSided）が失われ、口の中など裏から見る面が描かれない不具合を修正

結合後の共有マテリアルは side を 1 値しか持てず、常に FrontSide になっていた。
統合のグループをレンダーモードに加えて両面表示かどうかでも分け、両面のグループの
マテリアルを DoubleSide にした。両面のグループは `CombinedMToonMesh_<renderMode>_doubleSided`
という名前になる。両面と片面が混ざるモデルでは、統合メッシュが 1 つ（アウトラインがあれば 2 つ）増える
