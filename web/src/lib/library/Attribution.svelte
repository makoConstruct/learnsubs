<script lang="ts">import logo from './tmdb.svg';</script>
<!-- Unmodified official Primary full blue logo; https://www.themoviedb.org/about/logos-attribution. -->
<div class="credit small dim">
	<a href="https://www.themoviedb.org" aria-label="The Movie Database">
		<img src={logo} width="72" height="52" alt="TMDB" loading="lazy" />
	</a>
	<p>This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
</div>
<style>
	.credit { display:flex; align-items:center; gap:18px; margin-top:32px; max-width:700px; }
	.credit a { flex:0 0 72px; } .credit img { display:block; } .credit p { margin:0; font-size:12px; }
</style>
