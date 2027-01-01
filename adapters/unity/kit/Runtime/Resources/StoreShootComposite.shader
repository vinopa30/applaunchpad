// Lays the interface picture over the game picture. Interface pictures are drawn on a clear background,
// so their colours are already multiplied by their alpha.
Shader "Hidden/StoreShoot/Composite"
{
    Properties { _MainTex ("Texture", 2D) = "black" {} }
    SubShader
    {
        Cull Off ZWrite Off ZTest Always
        Blend One OneMinusSrcAlpha
        Pass
        {
            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "UnityCG.cginc"
            sampler2D _MainTex;
            v2f_img vert (appdata_img v) { return vert_img(v); }
            fixed4 frag (v2f_img i) : SV_Target { return tex2D(_MainTex, i.uv); }
            ENDHLSL
        }
    }
}
