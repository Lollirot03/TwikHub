pub mod kick;
pub mod twitch;

pub use kick::{KickChannel, KickClient, KickClip, KickClipDetail, KickClipsResponse, KickVideo, KickVideoDetail};
pub use twitch::{TwitchChannel, TwitchClient, TwitchClip, TwitchClipDetail, TwitchClipsResponse, TwitchVod, TwitchVodDetail};
