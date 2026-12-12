---
"@webxr-jp/mtoon-atlas": patch
---

直接光の入射光量を PI で clamp し、強いライト環境での白飛びを抑える

MToon の直接光は `lightColor / PI` を diffuse に掛けるため、ライト強度が PI を超えると diffuseColor を超えて白飛びしていた。WebGL 版（mtoon.frag）と WebGPU 版（MToonAtlasLightingModel）の両方で、直接光の lightColor（色×強度、点・スポットは減衰込み）を成分ごとに PI で clamp する。影は従来どおり shading 側に掛け、ambient / 環境光（indirect）は変更しない
