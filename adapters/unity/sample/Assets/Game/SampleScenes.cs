using StoreShootKit;
using UnityEngine;

/// <summary>Everything this game does to take part in a store shoot: name its scenes and say how to stage each.</summary>
static class SampleScenes
{
    [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
    static void Register()
    {
        StoreShoot.MobileQuality = "Mobile";
        StoreShoot.Register("orbit", r => SampleGame.Instance.Show("orbit", r.Number("speed", 1f), (int)r.Number("shapes", 9f)));
        StoreShoot.Register("wave", r =>
        {
            SampleGame.Instance.Show("wave", r.Number("speed", 1f), (int)r.Number("shapes", 11f));
            r.SettleSeconds = 0.5f;
        });
        StoreShoot.Register("gem", r => SampleGame.Instance.Show("gem", 1f, 1));
    }
}
